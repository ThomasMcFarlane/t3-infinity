package expo.modules.t3bgnotifications

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import java.net.URI
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class BgNotificationPreferences(
  val enabled: Boolean = true,
  val questions: Boolean = true,
  val approvals: Boolean = true,
  val alerts: Boolean = true,
  val prompts: Boolean = true,
) {
  fun allowsCategory(category: String): Boolean {
    if (!enabled) return false
    return when (category) {
      "questions" -> questions
      "approvals" -> approvals
      "alerts" -> alerts
      "prompts" -> prompts
      else -> false
    }
  }

  fun hasAnyCategoryEnabled(): Boolean {
    return questions || approvals || alerts || prompts
  }
}

data class BgConfigSnapshot(
  val baseUrl: String?,
  val authToken: String?,
  val preferences: BgNotificationPreferences,
  val locale: String,
  val hydrated: Boolean,
  val authPaused: Boolean,
  val authRetryAfterMs: Long = 0L,
  val intendedRunning: Boolean = false,
) {
  fun isAuthPausedActive(nowMs: Long = System.currentTimeMillis()): Boolean {
    return authPaused && nowMs < authRetryAfterMs
  }
}

/**
 * Private configuration and bounded canonical dedup store for background Momento sync.
 *
 * Security invariants:
 * - Uses Context.MODE_PRIVATE SharedPreferences only.
 * - Encrypts the bearer token with an Android Keystore AES-256-GCM key before persisting.
 *   If Keystore encryption is unavailable, keeps the token strictly in memory and never writes plaintext.
 * - Binds the bearer token to the validated Momento origin (changing origin clears the stored token).
 * - Validates Momento origin strictly (https:, or http: only on loopback / RFC1918 / Tailscale / .local / .ts.net).
 * - Never logs tokens, headers, or credentials.
 */
object T3BgConfigStore {
  private const val PREFS_NAME = "t3_bg_notifications"
  private const val KEY_BASE_URL = "base_url"
  private const val KEY_AUTH_TOKEN_ENC = "auth_token_enc"
  private const val KEY_ENABLED = "pref_enabled"
  private const val KEY_QUESTIONS = "pref_questions"
  private const val KEY_APPROVALS = "pref_approvals"
  private const val KEY_ALERTS = "pref_alerts"
  private const val KEY_PROMPTS = "pref_prompts"
  private const val KEY_LOCALE = "locale"
  private const val KEY_HYDRATED = "hydrated"
  private const val KEY_AUTH_PAUSED = "auth_paused"
  private const val KEY_AUTH_RETRY_AFTER_MS = "auth_retry_after_ms"
  private const val KEY_INTENDED_RUNNING = "intended_running"
  private const val KEY_SEEN_IDS = "seen_ids"

  private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
  private const val KEY_ALIAS = "t3_bg_notifications_token_key"
  private const val GCM_TAG_BITS = 128
  private const val GCM_IV_BYTES = 12

  const val MAX_SEEN_IDS = 2000
  const val AUTH_RETRY_BACKOFF_MS = 15L * 60L * 1000L
  const val AUTH_ALERT_ID_PREFIX = "alert:momento-paused:"

  private val lock = Any()
  @Volatile
  private var inMemoryToken: String? = null
  private val IPV4_REGEX = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")
  private val CONTROL_OR_SPACE_REGEX = Regex("[\\u0000-\\u001f\\u007f\\s\\\\]")

  private fun prefs(context: Context): SharedPreferences {
    return context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  }

  /**
   * Validate and normalise a Momento origin URL.
   * Allows https: for any valid host, and http: strictly for localhost, loopback,
   * RFC1918 private LAN, Tailscale CGNAT (100.64.0.0/10), `.local`, or `.ts.net`.
   */
  fun validateMomentoOrigin(rawUrl: String?): String? {
    if (rawUrl.isNullOrBlank()) return null
    val trimmed = rawUrl.trim().trimEnd('/')
    if (trimmed.isEmpty() || CONTROL_OR_SPACE_REGEX.containsMatchIn(trimmed)) return null
    return try {
      val uri = URI(trimmed)
      val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
      if (scheme != "https" && scheme != "http") return null
      if (!uri.rawUserInfo.isNullOrEmpty()) return null
      val host = uri.host?.lowercase(Locale.ROOT) ?: return null
      if (host.isEmpty()) return null
      if (scheme == "http" && !isLocalOrPrivateHost(host)) return null

      val port = uri.port
      val defaultPort = if (scheme == "https") 443 else 80
      val hostFormatted = if (host.contains(":") && !host.startsWith("[")) "[$host]" else host
      if (port == -1 || port == defaultPort) {
        "$scheme://$hostFormatted"
      } else if (port in 1..65535) {
        "$scheme://$hostFormatted:$port"
      } else {
        null
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun isLocalOrPrivateHost(host: String): Boolean {
    if (host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]") {
      return true
    }
    if (host.endsWith(".local") || host.endsWith(".ts.net")) {
      return true
    }
    val match = IPV4_REGEX.matchEntire(host) ?: return false
    val octets = match.groupValues.drop(1).map { it.toIntOrNull() ?: return false }
    if (octets.any { it < 0 || it > 255 }) return false
    val a = octets[0]
    val b = octets[1]
    if (a == 10 || a == 127) return true
    if (a == 192 && b == 168) return true
    if (a == 172 && b in 16..31) return true
    if (a == 100 && b in 64..127) return true // Tailscale CGNAT 100.64.0.0/10
    return false
  }

  fun normalizeLocale(rawLocale: String?): String {
    val clean = rawLocale?.trim()?.lowercase(Locale.ROOT)?.replace('_', '-')
    return if (clean != null && (clean == "th" || clean.startsWith("th-"))) "th" else "en-GB"
  }

  fun readConfig(context: Context): BgConfigSnapshot = synchronized(lock) {
    val sp = prefs(context)
    val baseUrl = validateMomentoOrigin(sp.getString(KEY_BASE_URL, null))
    val token = if (baseUrl == null) {
      null
    } else {
      inMemoryToken ?: readEncryptedToken(sp).also { inMemoryToken = it }
    }
    val preferences = BgNotificationPreferences(
      enabled = sp.getBoolean(KEY_ENABLED, true),
      questions = sp.getBoolean(KEY_QUESTIONS, true),
      approvals = sp.getBoolean(KEY_APPROVALS, true),
      alerts = sp.getBoolean(KEY_ALERTS, true),
      prompts = sp.getBoolean(KEY_PROMPTS, true),
    )
    val locale = normalizeLocale(sp.getString(KEY_LOCALE, "en-GB"))
    val hydrated = sp.getBoolean(KEY_HYDRATED, false)
    val authPaused = sp.getBoolean(KEY_AUTH_PAUSED, false)
    val authRetryAfterMs = sp.getLong(KEY_AUTH_RETRY_AFTER_MS, 0L)
    val intendedRunning = sp.getBoolean(KEY_INTENDED_RUNNING, false)
    BgConfigSnapshot(
      baseUrl = baseUrl,
      authToken = token,
      preferences = preferences,
      locale = locale,
      hydrated = hydrated,
      authPaused = authPaused,
      authRetryAfterMs = authRetryAfterMs,
      intendedRunning = intendedRunning,
    )
  }

  fun saveConfig(
    context: Context,
    baseUrl: String?,
    hasAuthTokenField: Boolean,
    authToken: String?,
    preferences: BgNotificationPreferences?,
    locale: String?,
    hydrated: Boolean?,
  ): BgConfigSnapshot = synchronized(lock) {
    val sp = prefs(context)
    val previousBaseUrl = validateMomentoOrigin(sp.getString(KEY_BASE_URL, null))
    val editor = sp.edit()
    var originChanged = false

    if (baseUrl != null) {
      val validated = validateMomentoOrigin(baseUrl)
      if (validated != previousBaseUrl) {
        originChanged = true
        // Bind token strictly to origin: never reuse a token across different Momento origins.
        inMemoryToken = null
        editor.remove(KEY_AUTH_TOKEN_ENC)
      }
      if (validated != null) {
        editor.putString(KEY_BASE_URL, validated)
      } else {
        editor.remove(KEY_BASE_URL)
      }
    }

    if (hasAuthTokenField) {
      val cleanToken = authToken?.trim()?.takeIf { it.isNotEmpty() }
      if (cleanToken == null) {
        inMemoryToken = null
        editor.remove(KEY_AUTH_TOKEN_ENC)
      } else {
        inMemoryToken = cleanToken
        val encrypted = encryptToken(cleanToken)
        if (encrypted != null) {
          editor.putString(KEY_AUTH_TOKEN_ENC, encrypted)
        } else {
          // Fail closed: never persist plaintext token if Keystore is unavailable.
          editor.remove(KEY_AUTH_TOKEN_ENC)
        }
      }
    }

    // Clear auth pause on every configure(...) call so foreground/config updates recover
    // cleanly from transient 401/403 responses.
    editor.putBoolean(KEY_AUTH_PAUSED, false)
    editor.putLong(KEY_AUTH_RETRY_AFTER_MS, 0L)
    removeSeenIdsWithPrefixLocked(sp, editor, AUTH_ALERT_ID_PREFIX)

    if (preferences != null) {
      editor.putBoolean(KEY_ENABLED, preferences.enabled)
      editor.putBoolean(KEY_QUESTIONS, preferences.questions)
      editor.putBoolean(KEY_APPROVALS, preferences.approvals)
      editor.putBoolean(KEY_ALERTS, preferences.alerts)
      editor.putBoolean(KEY_PROMPTS, preferences.prompts)
    }
    if (locale != null) {
      editor.putString(KEY_LOCALE, normalizeLocale(locale))
    }
    if (hydrated != null) {
      editor.putBoolean(KEY_HYDRATED, hydrated)
    }
    editor.apply()
    return readConfig(context)
  }

  fun saveToken(context: Context, token: String?) = synchronized(lock) {
    val sp = prefs(context)
    val editor = sp.edit()
    val cleanToken = token?.trim()?.takeIf { it.isNotEmpty() }
    if (cleanToken == null) {
      inMemoryToken = null
      editor.remove(KEY_AUTH_TOKEN_ENC)
    } else {
      inMemoryToken = cleanToken
      val encrypted = encryptToken(cleanToken)
      if (encrypted != null) {
        editor.putString(KEY_AUTH_TOKEN_ENC, encrypted)
      } else {
        editor.remove(KEY_AUTH_TOKEN_ENC)
      }
      editor.putBoolean(KEY_AUTH_PAUSED, false)
      editor.putLong(KEY_AUTH_RETRY_AFTER_MS, 0L)
      removeSeenIdsWithPrefixLocked(sp, editor, AUTH_ALERT_ID_PREFIX)
    }
    editor.apply()
  }

  fun clearAuth(context: Context) = synchronized(lock) {
    val sp = prefs(context)
    val editor = sp.edit()
    inMemoryToken = null
    editor
      .remove(KEY_AUTH_TOKEN_ENC)
      .putBoolean(KEY_AUTH_PAUSED, false)
      .putLong(KEY_AUTH_RETRY_AFTER_MS, 0L)
    removeSeenIdsWithPrefixLocked(sp, editor, AUTH_ALERT_ID_PREFIX)
    editor.apply()
  }

  fun clearAuthPaused(context: Context) = synchronized(lock) {
    val sp = prefs(context)
    val editor = sp.edit()
    editor
      .putBoolean(KEY_AUTH_PAUSED, false)
      .putLong(KEY_AUTH_RETRY_AFTER_MS, 0L)
    removeSeenIdsWithPrefixLocked(sp, editor, AUTH_ALERT_ID_PREFIX)
    editor.apply()
  }

  fun setAuthPaused(
    context: Context,
    paused: Boolean,
    backoffMs: Long = AUTH_RETRY_BACKOFF_MS,
  ) = synchronized(lock) {
    val retryAfter = if (paused) System.currentTimeMillis() + backoffMs.coerceAtLeast(0L) else 0L
    prefs(context).edit()
      .putBoolean(KEY_AUTH_PAUSED, paused)
      .putLong(KEY_AUTH_RETRY_AFTER_MS, retryAfter)
      .apply()
  }

  fun isAuthPausedActive(context: Context, nowMs: Long = System.currentTimeMillis()): Boolean = synchronized(lock) {
    val sp = prefs(context)
    val paused = sp.getBoolean(KEY_AUTH_PAUSED, false)
    if (!paused) return false
    val retryAfter = sp.getLong(KEY_AUTH_RETRY_AFTER_MS, 0L)
    if (nowMs >= retryAfter) {
      // Backoff elapsed: allow background sync to retry auth cleanly.
      sp.edit()
        .putBoolean(KEY_AUTH_PAUSED, false)
        .putLong(KEY_AUTH_RETRY_AFTER_MS, 0L)
        .apply()
      return false
    }
    true
  }

  fun setHydrated(context: Context, hydrated: Boolean) = synchronized(lock) {
    prefs(context).edit().putBoolean(KEY_HYDRATED, hydrated).apply()
  }

  fun setIntendedRunning(context: Context, intended: Boolean) = synchronized(lock) {
    prefs(context).edit().putBoolean(KEY_INTENDED_RUNNING, intended).apply()
  }

  fun isIntendedRunning(context: Context): Boolean = synchronized(lock) {
    prefs(context).getBoolean(KEY_INTENDED_RUNNING, false)
  }

  fun removeSeenIdsWithPrefix(context: Context, prefix: String): Int = synchronized(lock) {
    if (prefix.isEmpty()) return 0
    val sp = prefs(context)
    val editor = sp.edit()
    val removed = removeSeenIdsWithPrefixLocked(sp, editor, prefix)
    if (removed > 0) {
      editor.apply()
    }
    removed
  }

  private fun removeSeenIdsWithPrefixLocked(
    sp: SharedPreferences,
    editor: SharedPreferences.Editor,
    prefix: String,
  ): Int {
    val current = readSeenIdsLinked(sp)
    var removed = 0
    val iterator = current.iterator()
    while (iterator.hasNext()) {
      if (iterator.next().startsWith(prefix)) {
        iterator.remove()
        removed++
      }
    }
    if (removed > 0) {
      val arr = JSONArray()
      for (id in current) arr.put(id)
      editor.putString(KEY_SEEN_IDS, arr.toString())
    }
    return removed
  }

  fun getSeenIds(context: Context): List<String> = synchronized(lock) {
    readSeenIdsLinked(prefs(context)).toList()
  }

  fun mergeSeenIds(context: Context, ids: Collection<String>): Int = synchronized(lock) {
    val sp = prefs(context)
    val current = readSeenIdsLinked(sp)
    var changed = false
    for (raw in ids) {
      val clean = raw.trim()
      if (clean.isEmpty()) continue
      if (current.contains(clean)) {
        current.remove(clean)
      }
      current.add(clean)
      changed = true
    }
    trimToLimit(current)
    if (changed) {
      writeSeenIdsLinked(sp, current)
    }
    current.size
  }

  /**
   * Atomically check if [canonicalId] has already been seen and record it.
   * Returns true if this ID is newly added (not previously seen), false if duplicate.
   */
  fun recordSeenIfNew(context: Context, canonicalId: String): Boolean = synchronized(lock) {
    val clean = canonicalId.trim()
    if (clean.isEmpty()) return false
    val sp = prefs(context)
    val current = readSeenIdsLinked(sp)
    if (current.contains(clean)) return false
    current.add(clean)
    trimToLimit(current)
    writeSeenIdsLinked(sp, current)
    true
  }

  private fun readSeenIdsLinked(sp: SharedPreferences): LinkedHashSet<String> {
    val out = LinkedHashSet<String>()
    val raw = sp.getString(KEY_SEEN_IDS, null) ?: return out
    return try {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val value = arr.optString(i, "").trim()
        if (value.isNotEmpty()) out.add(value)
      }
      out
    } catch (_: Exception) {
      out
    }
  }

  private fun writeSeenIdsLinked(sp: SharedPreferences, ids: LinkedHashSet<String>) {
    val arr = JSONArray()
    for (id in ids) arr.put(id)
    sp.edit().putString(KEY_SEEN_IDS, arr.toString()).apply()
  }

  private fun trimToLimit(ids: LinkedHashSet<String>) {
    val iterator = ids.iterator()
    while (ids.size > MAX_SEEN_IDS && iterator.hasNext()) {
      iterator.next()
      iterator.remove()
    }
  }

  private fun getOrCreateKey(): SecretKey? {
    return try {
      val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
      val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
      if (existing != null) return existing
      val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
      val spec = KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
      keyGenerator.init(spec)
      keyGenerator.generateKey()
    } catch (_: Exception) {
      null
    }
  }

  private fun encryptToken(plainToken: String): String? {
    return try {
      val key = getOrCreateKey() ?: return null
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, key)
      val iv = cipher.iv
      val ciphertext = cipher.doFinal(plainToken.toByteArray(StandardCharsets.UTF_8))
      val combined = ByteArray(iv.size + ciphertext.size)
      System.arraycopy(iv, 0, combined, 0, iv.size)
      System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)
      Base64.encodeToString(combined, Base64.NO_WRAP)
    } catch (_: Exception) {
      null
    }
  }

  private fun readEncryptedToken(sp: SharedPreferences): String? {
    val encoded = sp.getString(KEY_AUTH_TOKEN_ENC, null) ?: return null
    return try {
      val key = getOrCreateKey() ?: return null
      val combined = Base64.decode(encoded, Base64.NO_WRAP)
      if (combined.size <= GCM_IV_BYTES) return null
      val iv = combined.copyOfRange(0, GCM_IV_BYTES)
      val ciphertext = combined.copyOfRange(GCM_IV_BYTES, combined.size)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
      val plainBytes = cipher.doFinal(ciphertext)
      String(plainBytes, StandardCharsets.UTF_8).trim().takeIf { it.isNotEmpty() }
    } catch (_: Exception) {
      null
    }
  }
}
