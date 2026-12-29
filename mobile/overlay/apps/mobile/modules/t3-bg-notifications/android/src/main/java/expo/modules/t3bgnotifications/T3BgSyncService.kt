package expo.modules.t3bgnotifications

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.random.Random

/**
 * Android ForegroundService (`dataSync`) that keeps a lightweight native Momento SSE
 * listener and fallback poll running while the React Native JS thread is suspended.
 *
 * Security & lifecycle guarantees:
 * - Never logs auth tokens or Authorization headers.
 * - Rejects non-HTTPS / non-local Momento URLs via [T3BgConfigStore.validateMomentoOrigin].
 * - Pauses cleanly on persistent 401/403 instead of looping.
 * - Handles Android 15 (API 35+) `onTimeout(startId, fgsType)` by stopping cleanly and
 *   scheduling a [T3BgRestartWorker] backoff restart via WorkManager.
 * - Stops automatically when notifications are globally disabled or permission is revoked.
 */
class T3BgSyncService : Service() {
  private val stopped = AtomicBoolean(false)
  private val workerStarted = AtomicBoolean(false)
  private val activeConnection = AtomicReference<HttpURLConnection?>(null)
  private val executor = Executors.newSingleThreadExecutor()
  @Volatile
  private var lastEventId: String? = null
  @Volatile
  private var lastPollAtMs: Long = 0L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: ACTION_START
    if (action == ACTION_STOP) {
      stopSelfCleanly(startId)
      return START_NOT_STICKY
    }

    val config = T3BgConfigStore.readConfig(this)
    promoteToForeground(config.locale)

    if (!shouldKeepRunning(config)) {
      stopSelfCleanly(startId)
      return START_NOT_STICKY
    }

    stopped.set(false)
    running.set(true)
    if (workerStarted.compareAndSet(false, true)) {
      executor.execute { runSyncLoop() }
    } else if (action == ACTION_REFRESH_CONFIG) {
      // Interrupt the active SSE read so new origin/token/prefs take effect quickly.
      disconnectActive()
    }
    return START_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    stopped.set(true)
    running.set(false)
    disconnectActive()
    val config = T3BgConfigStore.readConfig(this)
    if (shouldKeepRunning(config)) {
      T3BgRestartWorker.scheduleRestart(this, RESTART_DELAY_SECONDS)
    }
    stopSelfCleanly(startId)
  }

  override fun onDestroy() {
    stopped.set(true)
    running.set(false)
    disconnectActive()
    executor.shutdownNow()
    super.onDestroy()
  }

  private fun promoteToForeground(locale: String) {
    val notification = T3BgNotificationHelper.buildForegroundNotification(this, locale)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          T3BgNotificationHelper.FOREGROUND_NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        )
      } else {
        startForeground(T3BgNotificationHelper.FOREGROUND_NOTIFICATION_ID, notification)
      }
    } catch (_: Exception) {
      // Foreground promotion may fail if started outside allowed OS window.
      stopSelf()
    }
  }

  private fun stopSelfCleanly(startId: Int? = null) {
    stopped.set(true)
    running.set(false)
    disconnectActive()
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
    } catch (_: Exception) {
      // Ignore stopForeground race conditions.
    }
    if (startId != null) stopSelf(startId) else stopSelf()
  }

  private fun disconnectActive() {
    activeConnection.getAndSet(null)?.let { conn ->
      try {
        conn.disconnect()
      } catch (_: Exception) {
        // Ignore disconnect errors.
      }
    }
  }

  private fun shouldKeepRunning(config: BgConfigSnapshot): Boolean {
    return config.preferences.enabled &&
      config.preferences.hasAnyCategoryEnabled() &&
      !config.baseUrl.isNullOrBlank() &&
      !config.authPaused &&
      T3BgNotificationHelper.hasNotificationPermission(this)
  }

  private fun runSyncLoop() {
    var failures = 0
    while (!stopped.get() && !Thread.currentThread().isInterrupted) {
      val config = T3BgConfigStore.readConfig(this)
      if (!shouldKeepRunning(config)) {
        stopSelfCleanly()
        return
      }
      val baseUrl = config.baseUrl ?: run {
        stopSelfCleanly()
        return
      }

      try {
        val now = System.currentTimeMillis()
        if (now - lastPollAtMs >= POLL_INTERVAL_MS || !config.hydrated) {
          val ok = pollQuestions(baseUrl, config)
          if (!ok) {
            return
          }
          lastPollAtMs = System.currentTimeMillis()
        }

        val streamResult = streamEvents(baseUrl)
        when (streamResult) {
          StreamResult.AUTH_PAUSED -> {
            return
          }
          StreamResult.CLEAN_EOF -> {
            failures = 0
            sleepBackoff(0)
          }
          StreamResult.RETRY -> {
            sleepBackoff(failures++)
          }
          StreamResult.STOPPED -> {
            return
          }
        }
      } catch (_: InterruptedException) {
        return
      } catch (_: Exception) {
        if (stopped.get()) return
        sleepBackoff(failures++)
      }
    }
  }

  private enum class StreamResult {
    STOPPED,
    AUTH_PAUSED,
    CLEAN_EOF,
    RETRY,
  }

  private fun ensureToken(baseUrl: String, forceRefresh: Boolean = false): String? {
    if (!forceRefresh) {
      val existing = T3BgConfigStore.readConfig(this).authToken
      if (!existing.isNullOrBlank()) return existing
    }
    if (stopped.get()) return null

    var connection: HttpURLConnection? = null
    return try {
      val endpoint = URL("$baseUrl/api/v1/auth/tailscale-widget-token")
      connection = (endpoint.openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        connectTimeout = CONNECT_TIMEOUT_MS
        readTimeout = READ_TIMEOUT_MS
        requestMethod = "POST"
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
        setRequestProperty("Accept", "application/json")
        setRequestProperty("X-Momento-Client", CLIENT_HEADER)
      }
      activeConnection.set(connection)
      val payload = JSONObject()
        .put("project", JSONObject.NULL)
        .put("ttl_seconds", DEFAULT_TOKEN_TTL_SECONDS)
        .toString()
      OutputStreamWriter(connection.outputStream, StandardCharsets.UTF_8).use { writer ->
        writer.write(payload)
        writer.flush()
      }
      val code = connection.responseCode
      if (code == 401 || code == 403) {
        handleAuthFailure("Momento could not authorise background notifications.")
        return null
      }
      if (code !in 200..299) {
        return null
      }
      val body = connection.inputStream.bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
      val json = JSONObject(body)
      val token = json.optString("token", "").trim().takeIf { it.isNotEmpty() } ?: return null
      T3BgConfigStore.saveToken(this, token)
      token
    } catch (_: Exception) {
      null
    } finally {
      if (connection != null) {
        activeConnection.compareAndSet(connection, null)
        connection.disconnect()
      }
    }
  }

  private fun handleAuthFailure(message: String) {
    T3BgConfigStore.setAuthPaused(this, true)
    val config = T3BgConfigStore.readConfig(this)
    if (config.hydrated && config.preferences.allowsCategory("alerts")) {
      T3BgNotificationHelper.postIfNew(
        context = this,
        canonicalId = "alert:momento-paused:${slugForAlert(message)}",
        category = "alerts",
        title = if (config.locale == "th") "การซิงค์ Momento หยุดชั่วคราว" else "Momento sync paused",
        body = message,
        config = config,
      )
    }
    stopSelfCleanly()
  }

  private fun pollQuestions(baseUrl: String, config: BgConfigSnapshot): Boolean {
    var token = ensureToken(baseUrl, forceRefresh = false)
    if (stopped.get()) return false
    if (token == null) {
      if (T3BgConfigStore.readConfig(this).authPaused) return false
      return true
    }

    var retriedAuth = false
    val collected = ArrayList<JSONObject>()
    val seenCursors = HashSet<String>()
    var cursor: String? = null

    for (page in 0 until MAX_POLL_PAGES) {
      if (stopped.get()) return false
      val query = StringBuilder("status=open&limit=100")
      if (!cursor.isNullOrBlank()) {
        query.append("&cursor=").append(URLEncoder.encode(cursor, StandardCharsets.UTF_8.name()))
      }
      var connection: HttpURLConnection? = null
      try {
        val url = URL("$baseUrl/api/v1/questions?$query")
        connection = (url.openConnection() as HttpURLConnection).apply {
          instanceFollowRedirects = false
          connectTimeout = CONNECT_TIMEOUT_MS
          readTimeout = READ_TIMEOUT_MS
          requestMethod = "GET"
          setRequestProperty("Accept", "application/json")
          setRequestProperty("Authorization", "Bearer $token")
          setRequestProperty("X-Momento-Client", CLIENT_HEADER)
        }
        activeConnection.set(connection)
        val code = connection.responseCode
        if ((code == 401 || code == 403) && !retriedAuth) {
          retriedAuth = true
          activeConnection.compareAndSet(connection, null)
          connection.disconnect()
          connection = null
          token = ensureToken(baseUrl, forceRefresh = true)
          if (token == null) return false
          continue
        }
        if (code == 401 || code == 403) {
          handleAuthFailure("Momento could not authorise background notifications.")
          return false
        }
        if (code !in 200..299) {
          return true
        }
        val body = connection.inputStream.bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
        val json = JSONObject(body)
        val items = json.optJSONArray("questions")
          ?: json.optJSONArray("items")
          ?: json.optJSONArray("data")
          ?: JSONArray()
        for (i in 0 until items.length()) {
          val obj = items.optJSONObject(i) ?: continue
          collected.add(obj)
        }
        val nextCursor = json.optString("next_cursor", "")
          .ifBlank { json.optString("nextCursor", "") }
          .trim()
        if (nextCursor.isEmpty() || !seenCursors.add(nextCursor)) {
          break
        }
        cursor = nextCursor
      } finally {
        if (connection != null) {
          activeConnection.compareAndSet(connection, null)
          connection.disconnect()
        }
      }
    }

    val latestConfig = T3BgConfigStore.readConfig(this)
    if (!latestConfig.hydrated) {
      // First sync hydrates silently so existing open items never spam the user.
      val initialIds = collected.mapNotNull { canonicalIdForQuestion(it) }
      if (initialIds.isNotEmpty()) {
        T3BgConfigStore.mergeSeenIds(this, initialIds)
      }
      T3BgConfigStore.setHydrated(this, true)
      return true
    }

    for (question in collected) {
      if (stopped.get()) return false
      processQuestionJson(question, latestConfig)
    }
    return true
  }

  private fun streamEvents(baseUrl: String): StreamResult {
    var token = ensureToken(baseUrl, forceRefresh = false)
    if (stopped.get()) return StreamResult.STOPPED
    if (token == null) {
      return if (T3BgConfigStore.readConfig(this).authPaused) {
        StreamResult.AUTH_PAUSED
      } else {
        StreamResult.RETRY
      }
    }

    var connection: HttpURLConnection? = null
    return try {
      val url = URL("$baseUrl/api/v1/events/stream")
      connection = (url.openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        connectTimeout = CONNECT_TIMEOUT_MS
        readTimeout = SSE_READ_TIMEOUT_MS
        requestMethod = "GET"
        setRequestProperty("Accept", "text/event-stream")
        setRequestProperty("Cache-Control", "no-cache")
        setRequestProperty("Authorization", "Bearer $token")
        setRequestProperty("X-Momento-Client", CLIENT_HEADER)
        val savedEventId = lastEventId
        if (!savedEventId.isNullOrBlank()) {
          setRequestProperty("Last-Event-ID", savedEventId)
        }
      }
      activeConnection.set(connection)
      val code = connection.responseCode
      if (code == 401 || code == 403) {
        activeConnection.compareAndSet(connection, null)
        connection.disconnect()
        connection = null
        val refreshed = ensureToken(baseUrl, forceRefresh = true)
        if (refreshed == null) {
          return if (T3BgConfigStore.readConfig(this).authPaused) {
            StreamResult.AUTH_PAUSED
          } else {
            StreamResult.RETRY
          }
        }
        return StreamResult.RETRY
      }
      if (code !in 200..299) {
        return StreamResult.RETRY
      }

      BufferedReader(InputStreamReader(connection.inputStream, StandardCharsets.UTF_8)).use { reader ->
        var hasData = false
        while (!stopped.get() && !Thread.currentThread().isInterrupted) {
          val line = reader.readLine() ?: break
          when {
            line.startsWith("id:") -> {
              val value = line.substring(3).trim()
              if (value.isNotEmpty()) lastEventId = value
            }
            line.startsWith("data:") -> {
              hasData = true
            }
            line.isEmpty() -> {
              if (hasData) {
                hasData = false
                val latestConfig = T3BgConfigStore.readConfig(this)
                if (!shouldKeepRunning(latestConfig)) {
                  stopSelfCleanly()
                  return StreamResult.STOPPED
                }
                if (!pollQuestions(baseUrl, latestConfig)) {
                  return StreamResult.AUTH_PAUSED
                }
                lastPollAtMs = System.currentTimeMillis()
              }
            }
          }
        }
      }
      if (stopped.get()) StreamResult.STOPPED else StreamResult.CLEAN_EOF
    } catch (_: Exception) {
      if (stopped.get()) StreamResult.STOPPED else StreamResult.RETRY
    } finally {
      if (connection != null) {
        activeConnection.compareAndSet(connection, null)
        connection.disconnect()
      }
    }
  }

  private fun processQuestionJson(question: JSONObject, config: BgConfigSnapshot) {
    val status = question.optString("status", "").trim().lowercase(Locale.ROOT)
    if (status.isNotEmpty() && status != "open" && status != "active" && status != "pending") {
      return
    }
    if (question.optBoolean("expired", false)) {
      return
    }
    val approval = isApprovalQuestion(question)
    val category = if (approval) "approvals" else "questions"
    val canonicalId = canonicalIdForQuestion(question) ?: return
    val approvalObj = question.optJSONObject("approval")
    val prompts = question.optJSONArray("prompts")
    val firstPrompt = prompts?.optJSONObject(0)

    val project = nonEmpty(question.optString("project", ""))
    val rawTitle = if (approval) {
      nonEmpty(approvalObj?.optString("title", ""))
        ?: nonEmpty(question.optString("title", ""))
        ?: approvalKindLabel(nonEmpty(approvalObj?.optString("kind", "")) ?: nonEmpty(question.optString("kind", "")), config.locale)
    } else {
      nonEmpty(question.optString("title", ""))
        ?: if (config.locale == "th") "มีคำถามรอคำตอบของคุณ" else "Question needs your reply"
    }
    val title = if (project != null) "$rawTitle · $project" else rawTitle

    val body = nonEmpty(approvalObj?.optString("summary", ""))
      ?: nonEmpty(firstPrompt?.optString("prompt", ""))
      ?: nonEmpty(firstPrompt?.optString("title", ""))
      ?: nonEmpty(question.optString("summary", ""))
      ?: nonEmpty(question.optString("body", ""))
      ?: if (config.locale == "th") "แตะเพื่อเปิดใน T3 Infinity" else "Tap to open in T3 Infinity."

    val target = resolveDeepLink(question)

    T3BgNotificationHelper.postIfNew(
      context = this,
      canonicalId = canonicalId,
      category = category,
      title = title,
      body = body,
      deepLink = target.first,
      questionId = nonEmpty(question.optString("id", "")),
      approvalId = nonEmpty(approvalObj?.optString("approval_id", "")) ?: nonEmpty(approvalObj?.optString("id", "")),
      environmentId = target.second,
      threadId = target.third,
      config = config,
    )
  }

  private fun isApprovalQuestion(question: JSONObject): Boolean {
    if (question.optJSONObject("approval") != null) return true
    val kind = nonEmpty(question.optString("kind", ""))?.lowercase(Locale.ROOT)
    return kind == "secret_request" ||
      kind == "pod_raise" ||
      kind == "gws_token" ||
      kind == "approval" ||
      kind == "approval_request" ||
      kind == "permission_request"
  }

  private fun canonicalIdForQuestion(question: JSONObject): String? {
    val approval = isApprovalQuestion(question)
    val approvalObj = question.optJSONObject("approval")
    val questionId = nonEmpty(question.optString("id", ""))
    val approvalId = nonEmpty(approvalObj?.optString("approval_id", ""))
      ?: nonEmpty(approvalObj?.optString("id", ""))
    val issueId = nonEmpty(question.optString("issue_id", ""))
      ?: nonEmpty(question.optString("issueId", ""))
    val firstPromptId = nonEmpty(question.optJSONArray("prompts")?.optJSONObject(0)?.optString("id", ""))

    return if (approval) {
      when {
        approvalId != null -> "approval:$approvalId"
        questionId != null -> "approval:$questionId"
        issueId != null && firstPromptId != null -> "approval:$issueId:$firstPromptId"
        else -> null
      }
    } else {
      when {
        questionId != null -> "question:$questionId"
        issueId != null && firstPromptId != null -> "question:$issueId:$firstPromptId"
        else -> null
      }
    }
  }

  private fun resolveDeepLink(question: JSONObject): Triple<String?, String?, String?> {
    val link = nonEmpty(question.optString("thread_link", ""))
      ?: nonEmpty(question.optString("leaseThreadLink", ""))
      ?: nonEmpty(question.optJSONObject("lease")?.optString("t3_thread_link", ""))
    if (link != null) {
      val match = T3_THREAD_HREF_REGEX.matchEntire(link)
      if (match != null) {
        val envId = match.groupValues[1]
        val threadId = match.groupValues[2]
        return Triple("/threads/$envId/$threadId", envId, threadId)
      }
    }
    val hostContext = question.optJSONObject("host_context")
    val envId = nonEmpty(question.optString("environment_id", ""))
      ?: nonEmpty(question.optString("environmentId", ""))
      ?: nonEmpty(hostContext?.optString("environment_id", ""))
      ?: nonEmpty(hostContext?.optString("environmentId", ""))
    val threadId = nonEmpty(question.optString("thread_id", ""))
      ?: nonEmpty(question.optString("threadId", ""))
      ?: nonEmpty(hostContext?.optString("thread_id", ""))
      ?: nonEmpty(hostContext?.optString("threadId", ""))
    if (envId != null && threadId != null) {
      val encEnv = URLEncoder.encode(envId, StandardCharsets.UTF_8.name())
      val encThread = URLEncoder.encode(threadId, StandardCharsets.UTF_8.name())
      return Triple("/threads/$encEnv/$encThread", envId, threadId)
    }
    return Triple(null, envId, threadId)
  }

  private fun approvalKindLabel(kind: String?, locale: String): String {
    val isThai = locale == "th"
    return when (kind) {
      "secret_request" -> if (isThai) "คำขอข้อมูลลับ" else "Secret request"
      "pod_raise" -> if (isThai) "คำขอขยายพอด" else "Pod raise approval"
      "gws_token" -> if (isThai) "คำขออนุมัติ Google Workspace" else "Google Workspace approval"
      else -> if (isThai) "มีการร้องขอการอนุมัติ" else "Approval requested"
    }
  }

  private fun slugForAlert(value: String): String {
    val slug = value.lowercase(Locale.ROOT)
      .replace(Regex("[^a-z0-9]+"), "-")
      .trim('-')
      .take(64)
    return slug.ifEmpty { "sync-paused" }
  }

  private fun nonEmpty(raw: String?): String? {
    val clean = raw?.trim()
    return if (clean.isNullOrEmpty() || clean == "null") null else clean
  }

  private fun sleepBackoff(attempt: Int) {
    val exp = attempt.coerceIn(0, 6)
    val baseMs = minOf(MAX_BACKOFF_MS, BASE_BACKOFF_MS shl exp)
    val jitterMs = Random.nextLong(0L, JITTER_MS)
    Thread.sleep(minOf(MAX_BACKOFF_MS, baseMs + jitterMs))
  }

  companion object {
    const val ACTION_START = "expo.modules.t3bgnotifications.ACTION_START"
    const val ACTION_STOP = "expo.modules.t3bgnotifications.ACTION_STOP"
    const val ACTION_REFRESH_CONFIG = "expo.modules.t3bgnotifications.ACTION_REFRESH_CONFIG"

    private const val CLIENT_HEADER = "t3-infinity-android-bg"
    private const val DEFAULT_TOKEN_TTL_SECONDS = 1800
    private const val CONNECT_TIMEOUT_MS = 10_000
    private const val READ_TIMEOUT_MS = 15_000
    private const val SSE_READ_TIMEOUT_MS = 65_000
    private const val POLL_INTERVAL_MS = 30_000L
    private const val MAX_POLL_PAGES = 5
    private const val BASE_BACKOFF_MS = 1_000L
    private const val MAX_BACKOFF_MS = 60_000L
    private const val JITTER_MS = 1_000L
    private const val RESTART_DELAY_SECONDS = 60L

    private val T3_THREAD_HREF_REGEX = Regex("^t3-thread://([^/]+)/([^/?#]+).*$")
    private val running = AtomicBoolean(false)

    fun isRunning(): Boolean = running.get()

    fun startIfAllowed(context: Context): Boolean {
      val config = T3BgConfigStore.readConfig(context)
      if (
        !config.preferences.enabled ||
        !config.preferences.hasAnyCategoryEnabled() ||
        config.baseUrl.isNullOrBlank() ||
        config.authPaused ||
        !T3BgNotificationHelper.hasNotificationPermission(context)
      ) {
        stop(context)
        return false
      }
      T3BgRestartWorker.cancelScheduledRestart(context)
      val intent = Intent(context, T3BgSyncService::class.java).apply {
        action = if (running.get()) ACTION_REFRESH_CONFIG else ACTION_START
      }
      return try {
        ContextCompat.startForegroundService(context, intent)
        true
      } catch (_: Exception) {
        false
      }
    }

    fun stop(context: Context) {
      T3BgRestartWorker.cancelScheduledRestart(context)
      if (!running.get()) return
      try {
        val intent = Intent(context, T3BgSyncService::class.java).apply {
          action = ACTION_STOP
        }
        context.stopService(intent)
      } catch (_: Exception) {
        // Ignore stop errors.
      } finally {
        running.set(false)
      }
    }
  }
}
