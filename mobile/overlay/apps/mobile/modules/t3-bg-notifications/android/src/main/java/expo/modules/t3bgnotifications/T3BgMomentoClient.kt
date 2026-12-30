package expo.modules.t3bgnotifications

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.time.Instant
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Shared Momento HTTP client, approval/expiry classifier, canonical ID builder, and
 * SSE event filter used by both [T3BgSyncService] and [T3BgRestartWorker].
 */
object T3BgMomentoClient {
  const val CLIENT_HEADER = "t3-infinity-android-bg"
  const val DEFAULT_TOKEN_TTL_SECONDS = 1800
  const val CONNECT_TIMEOUT_MS = 10_000
  const val READ_TIMEOUT_MS = 15_000
  const val MAX_POLL_PAGES = 5
  const val SSE_EVENT_TYPES_QUERY =
    "question.opened,question.refreshed,question.answered,question.cancelled,question.dismissed,question.expired"

  enum class PollResult {
    OK,
    RETRY,
    AUTH_PAUSED,
    STOPPED,
  }

  private val T3_THREAD_HREF_REGEX = Regex("^t3-thread://v2/([^/?#]+)/([^/?#]+)$")

  private val IGNORED_SSE_EVENTS = setOf(
    "lease.heartbeat",
    "question.draft_updated",
    "question_draft_updated",
    "approval.expired",
    "approval_expired",
  )

  private val READY_FOR_TEST_KINDS = setOf(
    "ready_for_test",
    "ready-for-test",
    "sign_off",
    "sign-off",
    "signoff",
    "test_sign_off",
    "rft",
  )

  private fun normalizeApprovalToken(raw: String?): String {
    return raw?.trim()?.lowercase(Locale.ROOT)?.replace('-', '_') ?: ""
  }

  private val APPROVAL_HOST_CONTEXT_KINDS = setOf(
    "approval",
    "approval_request",
    "permission",
    "permission_request",
    "secret_request",
    "access",
    "access_approval",
    "access_request",
    "access_grant",
    "command_approval",
    "host_approval",
    "host_ssh",
    "host_ssh_approval",
    "host_raise",
    "mcp_approval",
    "mcp_permission",
    "pod_exec",
    "pod_raise",
    "lan_egress",
    "resource",
    "resource_raise",
    "db_read",
    "ssh",
    "ssh_approval",
    "ssh_extend",
    "ssh_lease",
    "ssh_request",
    "keywarden",
    "keywarden_approval",
    "gws_token",
  )

  private val EXPLICIT_APPROVAL_KINDS = setOf(
    "ssh",
    "host_ssh",
    "host_ssh_approval",
    "ssh_approval",
    "ssh_extend",
    "ssh_lease",
    "ssh_request",
    "pod_exec",
    "pod_raise",
    "host_raise",
    "lan_egress",
    "resource_raise",
    "db_read",
    "secret_request",
    "access_approval",
    "command_approval",
    "host_approval",
    "keywarden_approval",
    "gws_token",
  )

  private val APPROVAL_SOURCES = setOf(
    "cloudwarden",
    "keywarden",
    "keywarden_ssh",
    "keywarden_approval",
    "agent_resource",
    "agent_resource_broker",
    "agent_ssh",
    "agent_access",
    "host_ssh",
    "host_ssh_approval",
    "ssh",
    "ssh_approval",
    "ssh_extend",
    "ssh_lease",
    "ssh_request",
    "access_approval",
    "command_approval",
    "secret_request",
    "pod_exec",
    "pod_raise",
    "host_raise",
    "lan_egress",
    "resource_raise",
    "db_read",
    "gws_token",
  )

  private val APPROVAL_TITLE_SIGNAL_REGEX = Regex(
    "^\\s*(?!.*\\?\\s*$)(?:(?:keywarden(?:\\s+t3)?[_\\s-]+ssh|keywarden|cloudwarden|agent[-_]resource|host[_\\s-]?ssh|ssh|command|host|access|pod[_\\s-]?raise|host[_\\s-]?raise|resource[_\\s-]?raise|db[_\\s-]?read)[_\\s-]+(?:approval|lease|request|grant)|cloudwarden[_\\s-]+secret[_\\s-]?request|secret[_\\s-]?request|db[_\\s-]?read|allow[_\\s-]+access|permission[_\\s-]+(?:request|prompt|approval)|approval[_\\s-]+request)(?:\\s+v\\d+)?(?:\\s*[:\\u2014\\u2013-].*|\\s+(?:for|to|on)\\b.*)?\\s*$",
    RegexOption.IGNORE_CASE,
  )

  private val APPROVAL_PROMPT_ID_REGEX = Regex(
    "^(?:ssh[_\\s-]?(?:approval|lease|request)|host[_\\s-]?ssh(?:[_\\s-]?(?:approval|lease|request))?|keywarden[_\\s-]?(?:approval|lease|request)|cloudwarden[_\\s-]?(?:approval|request)|agent[-_]resource(?:[_\\s-]?(?:approval|raise|request))?|command[_\\s-]?approval|host[_\\s-]?approval|access[_\\s-]?(?:approval|request|grant)|secret[_\\s-]?request|pod[_\\s-]?raise|host[_\\s-]?raise|resource[_\\s-]?raise|db[_\\s-]?read|gws[_\\s-]?token|permission[_\\s-]?(?:request|approval)|approval[_\\s-]?request)$",
    RegexOption.IGNORE_CASE,
  )

  private val APPROVE_LABEL_REGEX = Regex(
    "^\\s*(?:always\\s+)?(?:approve|allow|grant|permit|accept|yes)\\b",
    RegexOption.IGNORE_CASE,
  )
  private val DENY_LABEL_REGEX = Regex(
    "^\\s*(?:deny|refuse|decline|reject|block|cancel)\\b|^\\s*no(?:\\s*$|[.,!?:;]|(?:\\s+(?:thanks|way|don'?t|do\\s+not|cancel|deny|refuse|reject|block|stop|keep|abort|skip))\\b)",
    RegexOption.IGNORE_CASE,
  )
  private val EXPLICIT_APPROVE_LABEL_REGEX = Regex(
    "^\\s*(?:always\\s+)?(?:approve|allow|grant|permit|accept)\\b",
    RegexOption.IGNORE_CASE,
  )
  private val EXPLICIT_DENY_LABEL_REGEX = Regex(
    "^\\s*(?:deny|refuse|decline|reject|block)\\b",
    RegexOption.IGNORE_CASE,
  )

  fun shouldIgnoreSseEvent(eventType: String?, dataPayload: String?): Boolean {
    val normalizedEvent = nonEmpty(eventType)?.lowercase(Locale.ROOT)
    if (normalizedEvent != null && IGNORED_SSE_EVENTS.contains(normalizedEvent)) {
      return true
    }
    if (!dataPayload.isNullOrBlank()) {
      try {
        val json = JSONObject(dataPayload)
        val payloadType = nonEmpty(json.optString("kind", ""))
          ?: nonEmpty(json.optString("type", ""))
          ?: nonEmpty(json.optString("event", ""))
        if (payloadType != null && IGNORED_SSE_EVENTS.contains(payloadType.lowercase(Locale.ROOT))) {
          return true
        }
      } catch (_: Exception) {
        // Non-JSON SSE data: do not ignore.
      }
    }
    return false
  }

  fun ensureToken(
    context: Context,
    baseUrl: String,
    forceRefresh: Boolean = false,
    stopped: AtomicBoolean = AtomicBoolean(false),
    connectionRef: AtomicReference<HttpURLConnection?>? = null,
    onConnectionOpened: ((HttpURLConnection) -> Unit)? = null,
    onConnectionClosed: ((HttpURLConnection) -> Unit)? = null,
    onAuthFailure: ((String) -> Unit)? = null,
  ): String? {
    if (!forceRefresh) {
      val existing = T3BgConfigStore.readConfig(context).authToken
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
      connectionRef?.set(connection)
      onConnectionOpened?.invoke(connection)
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
        handleAuthFailure(context, null, onAuthFailure)
        return null
      }
      if (code !in 200..299) {
        return null
      }
      val body = connection.inputStream.bufferedReader(StandardCharsets.UTF_8).use { it.readText() }
      val json = JSONObject(body)
      val token = json.optString("token", "").trim().takeIf { it.isNotEmpty() } ?: return null
      T3BgConfigStore.saveToken(context, token)
      token
    } catch (_: Exception) {
      null
    } finally {
      if (connection != null) {
        connectionRef?.compareAndSet(connection, null)
        onConnectionClosed?.invoke(connection)
        connection.disconnect()
      }
    }
  }

  fun handleAuthFailure(
    context: Context,
    message: String? = null,
    onAuthFailure: ((String) -> Unit)? = null,
  ) {
    T3BgConfigStore.setAuthPaused(context, true)
    val config = T3BgConfigStore.readConfig(context)
    val isThai = config.locale == "th"
    val resolvedBody = message?.trim()?.takeIf { it.isNotEmpty() }
      ?: if (isThai) {
        "Momento ไม่สามารถยืนยันสิทธิ์การแจ้งเตือนพื้นหลังได้"
      } else {
        "Momento could not authorise background notifications."
      }
    val alertSlug = if (message.isNullOrBlank()) "auth-failed" else slugForAlert(message)
    if (config.hydrated && config.preferences.allowsCategory("alerts")) {
      T3BgNotificationHelper.postIfNew(
        context = context,
        canonicalId = "${T3BgConfigStore.AUTH_ALERT_ID_PREFIX}$alertSlug",
        category = "alerts",
        title = if (isThai) "การซิงค์ Momento หยุดชั่วคราว" else "Momento sync paused",
        body = resolvedBody,
        config = config,
      )
    }
    onAuthFailure?.invoke(resolvedBody)
  }

  fun pollQuestions(
    context: Context,
    baseUrl: String,
    config: BgConfigSnapshot,
    stopped: AtomicBoolean = AtomicBoolean(false),
    connectionRef: AtomicReference<HttpURLConnection?>? = null,
    onConnectionOpened: ((HttpURLConnection) -> Unit)? = null,
    onConnectionClosed: ((HttpURLConnection) -> Unit)? = null,
    onAuthFailure: ((String) -> Unit)? = null,
  ): PollResult {
    var token = ensureToken(
      context = context,
      baseUrl = baseUrl,
      forceRefresh = false,
      stopped = stopped,
      connectionRef = connectionRef,
      onConnectionOpened = onConnectionOpened,
      onConnectionClosed = onConnectionClosed,
      onAuthFailure = onAuthFailure,
    )
    if (stopped.get()) return PollResult.STOPPED
    if (token == null) {
      return if (T3BgConfigStore.isAuthPausedActive(context)) {
        PollResult.AUTH_PAUSED
      } else {
        PollResult.RETRY
      }
    }

    var retriedAuth = false
    val collected = ArrayList<JSONObject>()
    val seenCursors = HashSet<String>()
    var cursor: String? = null

    for (page in 0 until MAX_POLL_PAGES) {
      if (stopped.get()) return PollResult.STOPPED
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
        connectionRef?.set(connection)
        onConnectionOpened?.invoke(connection)
        val code = connection.responseCode
        if ((code == 401 || code == 403) && !retriedAuth) {
          retriedAuth = true
          connectionRef?.compareAndSet(connection, null)
          onConnectionClosed?.invoke(connection)
          connection.disconnect()
          connection = null
          token = ensureToken(
            context = context,
            baseUrl = baseUrl,
            forceRefresh = true,
            stopped = stopped,
            connectionRef = connectionRef,
            onConnectionOpened = onConnectionOpened,
            onConnectionClosed = onConnectionClosed,
            onAuthFailure = onAuthFailure,
          )
          if (stopped.get()) return PollResult.STOPPED
          if (token == null) {
            return if (T3BgConfigStore.isAuthPausedActive(context)) {
              PollResult.AUTH_PAUSED
            } else {
              PollResult.RETRY
            }
          }
          continue
        }
        if (code == 401 || code == 403) {
          handleAuthFailure(context, null, onAuthFailure)
          return PollResult.AUTH_PAUSED
        }
        if (code !in 200..299) {
          return PollResult.RETRY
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
      } catch (_: Exception) {
        return if (stopped.get()) PollResult.STOPPED else PollResult.RETRY
      } finally {
        if (connection != null) {
          connectionRef?.compareAndSet(connection, null)
          onConnectionClosed?.invoke(connection)
          connection.disconnect()
        }
      }
    }

    val latestConfig = T3BgConfigStore.readConfig(context)
    if (!latestConfig.hydrated) {
      // First sync hydrates silently so existing open items never spam the user.
      val initialIds = collected.mapNotNull { canonicalIdForQuestion(it) }
      if (initialIds.isNotEmpty()) {
        T3BgConfigStore.mergeSeenIds(context, initialIds)
      }
      T3BgConfigStore.setHydrated(context, true)
      return PollResult.OK
    }

    val nowMs = System.currentTimeMillis()
    for (question in collected) {
      if (stopped.get()) return PollResult.STOPPED
      processQuestionJson(context, question, latestConfig, nowMs)
    }
    return PollResult.OK
  }

  fun processQuestionJson(
    context: Context,
    question: JSONObject,
    config: BgConfigSnapshot,
    nowMs: Long = System.currentTimeMillis(),
  ) {
    val status = question.optString("status", "").trim().lowercase(Locale.ROOT)
    if (status.isNotEmpty() && status != "open" && status != "active" && status != "pending") {
      return
    }
    if (isQuestionExpired(question, nowMs)) {
      return
    }
    val approval = isApprovalQuestion(question)
    val category = if (approval) "approvals" else "questions"
    val tab = if (approval) "approvals" else "questions"
    val itemKind = if (approval) {
      "approval"
    } else if (isReadyForTestQuestion(question)) {
      "sign_off"
    } else {
      "question"
    }
    val canonicalId = canonicalIdForQuestion(question) ?: return
    val approvalObj = question.optJSONObject("approval")
    val prompts = question.optJSONArray("prompts")
    val firstPrompt = prompts?.optJSONObject(0)

    val project = nonEmpty(question.optString("project", ""))
    val rawTitle = if (approval) {
      nonEmpty(approvalObj?.optString("title", ""))
        ?: nonEmpty(question.optString("title", ""))
        ?: approvalKindLabel(
          nonEmpty(approvalObj?.optString("kind", "")) ?: nonEmpty(question.optString("kind", "")),
          config.locale,
        )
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
      context = context,
      canonicalId = canonicalId,
      category = category,
      title = title,
      body = body,
      deepLink = target.first,
      questionId = nonEmpty(question.optString("id", "")),
      approvalId = nonEmpty(approvalObj?.optString("approval_id", ""))
        ?: nonEmpty(approvalObj?.optString("id", "")),
      environmentId = target.second,
      threadId = target.third,
      tab = tab,
      itemKind = itemKind,
      sourceThreadId = target.third,
      config = config,
    )
  }

  /**
   * Checks `approval.expires_at` / `expiresAt` / `expiry` (and question-level equivalents),
   * matching `isQuestionExpired` in `src/momento-api-client.mjs`.
   */
  fun isQuestionExpired(question: JSONObject, nowMs: Long = System.currentTimeMillis()): Boolean {
    val approvalObj = question.optJSONObject("approval")
    val expiryMs = extractExpiryMs(approvalObj, "expires_at")
      ?: extractExpiryMs(approvalObj, "expiresAt")
      ?: extractExpiryMs(approvalObj, "expiry")
      ?: extractExpiryMs(question, "expires_at")
      ?: extractExpiryMs(question, "expiresAt")
      ?: extractExpiryMs(question, "expiry")
    return expiryMs != null && expiryMs <= nowMs
  }

  private fun extractExpiryMs(obj: JSONObject?, key: String): Long? {
    if (obj == null || !obj.has(key) || obj.isNull(key)) return null
    val raw = obj.opt(key) ?: return null
    return when (raw) {
      is Number -> raw.toLong()
      is String -> parseIsoTimestampMs(raw.trim())
      else -> null
    }
  }

  private fun parseIsoTimestampMs(raw: String): Long? {
    if (raw.isEmpty()) return null
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Instant.parse(raw).toEpochMilli()
      } else {
        val patterns = arrayOf(
          "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
          "yyyy-MM-dd'T'HH:mm:ss'Z'",
          "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
          "yyyy-MM-dd'T'HH:mm:ssXXX",
        )
        for (pattern in patterns) {
          try {
            val fmt = SimpleDateFormat(pattern, Locale.US).apply {
              timeZone = TimeZone.getTimeZone("UTC")
            }
            val parsed = fmt.parse(raw)
            if (parsed != null) return parsed.time
          } catch (_: Exception) {
            // Try next pattern.
          }
        }
        null
      }
    } catch (_: Exception) {
      null
    }
  }

  /**
   * Mirrors `isReadyForTestQuestion` in `src/momento-api-client.mjs` so sign-off /
   * Ready-for-test items stay out of approval heuristics unless they carry a real
   * structured `approval` object.
   */
  fun isReadyForTestQuestion(question: JSONObject): Boolean {
    fun matches(obj: JSONObject?, key: String): Boolean {
      if (obj == null || obj.isNull(key)) return false
      val raw = obj.opt(key) as? String ?: return false
      return READY_FOR_TEST_KINDS.contains(raw.trim().lowercase(Locale.ROOT))
    }
    val hostCtx = question.optJSONObject("host_context")
    val metadata = question.optJSONObject("metadata")
    return matches(question, "kind") ||
      matches(question, "type") ||
      matches(question, "question_kind") ||
      matches(question, "category") ||
      matches(hostCtx, "kind") ||
      matches(hostCtx, "type") ||
      matches(metadata, "kind") ||
      matches(metadata, "type") ||
      question.optBoolean("ready_for_test", false) ||
      hostCtx?.optBoolean("ready_for_test", false) == true
  }

  /**
   * Mirrors `isApprovalQuestion` in `src/momento-api-client.mjs` so native and JS produce
   * the exact same `approval:<id>` vs `question:<id>` canonical ID and category toggle.
   */
  fun isApprovalQuestion(question: JSONObject): Boolean {
    if (!question.isNull("approval") && question.opt("approval") != null) {
      return true
    }
    if (isReadyForTestQuestion(question)) {
      return false
    }
    if (hasExplicitStructuredApprovalKind(question)) {
      return true
    }
    val kind = normalizeApprovalToken(question.optString("kind", ""))
    val hasStructuredMark = APPROVAL_HOST_CONTEXT_KINDS.contains(kind) || hasApprovalHostContext(question)
    if (hasStructuredMark) {
      return hasValidApprovalOptions(question, requireExplicitVerbs = false)
    }
    if (hasApprovalPromptSignal(question)) {
      return hasValidApprovalOptions(question, requireExplicitVerbs = true)
    }
    return false
  }

  private fun collectApprovalTokens(question: JSONObject): Pair<List<String>, List<String>> {
    val ctx = question.optJSONObject("host_context")
    val meta = question.optJSONObject("metadata")
    val approvalObj = question.optJSONObject("approval")
    val kinds = listOf(
      question.optString("kind", ""),
      question.optString("type", ""),
      question.optString("question_kind", ""),
      question.optString("approval_kind", ""),
      question.optString("approvalKind", ""),
      ctx?.optString("kind", ""),
      ctx?.optString("type", ""),
      ctx?.optString("action", ""),
      ctx?.optString("approval_kind", ""),
      ctx?.optString("approvalKind", ""),
      ctx?.optString("request_kind", ""),
      ctx?.optString("requestKind", ""),
      ctx?.optString("approval_action", ""),
      ctx?.optString("approvalAction", ""),
      ctx?.optString("category", ""),
      meta?.optString("kind", ""),
      meta?.optString("type", ""),
      meta?.optString("approval_kind", ""),
      meta?.optString("approvalKind", ""),
      approvalObj?.optString("action", ""),
      approvalObj?.optString("kind", ""),
    ).map { normalizeApprovalToken(it) }.filter { it.isNotEmpty() }
    val sources = listOf(
      question.optString("asked_by", ""),
      question.optString("source", ""),
      ctx?.optString("source", ""),
      ctx?.optString("tool", ""),
      ctx?.optString("provider", ""),
      meta?.optString("source", ""),
      meta?.optString("tool", ""),
      meta?.optString("provider", ""),
    ).map { normalizeApprovalToken(it) }.filter { it.isNotEmpty() }
    return Pair(kinds, sources)
  }

  private fun hasExplicitApprovalFlags(ctx: JSONObject?): Boolean {
    if (ctx == null) return false
    if (ctx.optBoolean("approval", false) || ctx.optBoolean("mcp_approval", false)) return true
    val payloadKeys = arrayOf(
      "secret_request",
      "access_approval",
      "ssh_approval",
      "host_ssh_approval",
      "ssh_lease",
      "ssh_request",
      "keywarden_approval",
      "command_approval",
      "pod_raise",
      "host_raise",
      "resource_raise",
      "db_read",
    )
    for (key in payloadKeys) {
      if (isTruthyFlagOrPayload(ctx, key)) return true
    }
    return false
  }

  private fun hasExplicitStructuredApprovalKind(question: JSONObject): Boolean {
    val (kinds, sources) = collectApprovalTokens(question)
    if (kinds.any { EXPLICIT_APPROVAL_KINDS.contains(it) }) return true
    if (sources.any { EXPLICIT_APPROVAL_KINDS.contains(it) }) return true
    return hasExplicitApprovalFlags(question.optJSONObject("host_context"))
  }

  private fun hasApprovalHostContext(question: JSONObject): Boolean {
    val (kinds, sources) = collectApprovalTokens(question)
    if (kinds.any { APPROVAL_HOST_CONTEXT_KINDS.contains(it) }) return true
    if (sources.any { APPROVAL_SOURCES.contains(it) }) return true
    val ctx = question.optJSONObject("host_context") ?: return false
    if (ctx.optBoolean("approval", false) || ctx.optBoolean("permission", false)) return true
    if (hasExplicitApprovalFlags(ctx)) return true
    if (isTruthyFlagOrPayload(ctx, "access_request")) return true
    if (ctx.optBoolean("mcp_permission", false)) return true
    return false
  }

  private fun isTruthyFlagOrPayload(obj: JSONObject, key: String): Boolean {
    if (!obj.has(key) || obj.isNull(key)) return false
    val value = obj.opt(key) ?: return false
    return when (value) {
      is Boolean -> value
      is JSONObject -> true
      is String -> value.trim().let { it.isNotEmpty() && !it.equals("false", ignoreCase = true) }
      else -> false
    }
  }

  private fun hasApprovalPromptSignal(question: JSONObject): Boolean {
    val title = nonEmpty(question.optString("title", ""))
    if (title != null && APPROVAL_TITLE_SIGNAL_REGEX.containsMatchIn(title)) {
      return true
    }
    val prompts = question.optJSONArray("prompts") ?: return false
    if (prompts.length() != 1) return false
    val prompt = prompts.optJSONObject(0) ?: return false
    val promptId = nonEmpty(prompt.optString("id", "")) ?: return false
    return APPROVAL_PROMPT_ID_REGEX.matches(promptId)
  }

  private fun hasValidApprovalOptions(question: JSONObject, requireExplicitVerbs: Boolean): Boolean {
    if (!question.isNull("approval") && question.opt("approval") != null) return false
    val prompts = question.optJSONArray("prompts") ?: return false
    if (prompts.length() != 1) return false
    val prompt = prompts.optJSONObject(0) ?: return false
    if (nonEmpty(prompt.optString("id", "")) == null) return false
    if (prompt.optBoolean("multi_select", false)) return false
    val options = prompt.optJSONArray("options") ?: return false
    if (options.length() != 2) return false

    val approveRegex = if (requireExplicitVerbs) EXPLICIT_APPROVE_LABEL_REGEX else APPROVE_LABEL_REGEX
    val denyRegex = if (requireExplicitVerbs) EXPLICIT_DENY_LABEL_REGEX else DENY_LABEL_REGEX
    var positiveId: String? = null
    var negativeId: String? = null

    for (i in 0 until options.length()) {
      val opt = options.optJSONObject(i) ?: return false
      val optId = nonEmpty(opt.optString("id", "")) ?: return false
      val label = nonEmpty(opt.optString("label", "")) ?: return false
      val isPos = approveRegex.containsMatchIn(label)
      val isNeg = denyRegex.containsMatchIn(label)
      if (isPos && isNeg) return false
      when {
        isPos -> {
          if (positiveId != null) return false
          positiveId = optId
        }
        isNeg -> {
          if (negativeId != null) return false
          negativeId = optId
        }
        else -> return false
      }
    }
    return positiveId != null && negativeId != null && positiveId != negativeId
  }

  fun canonicalIdForQuestion(question: JSONObject): String? {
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

  fun resolveDeepLink(question: JSONObject): Triple<String?, String?, String?> {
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

  fun approvalKindLabel(kind: String?, locale: String): String {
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
}
