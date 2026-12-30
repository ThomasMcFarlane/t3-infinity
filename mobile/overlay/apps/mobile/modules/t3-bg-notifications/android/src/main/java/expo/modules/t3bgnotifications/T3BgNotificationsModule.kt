package expo.modules.t3bgnotifications

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3BgNotificationsModule : Module() {
  private var initialTapPayload: Map<String, String>? = null
  private var initialTapConsumed = false
  private var lastHandledIntentIdentity: String? = null

  private fun extractTapPayload(intent: Intent?): Map<String, String>? {
    if (intent == null) return null
    val isBgNotif =
      intent.action == T3BgNotificationHelper.ACTION_INFINITY_NOTIFICATION_TAP ||
        intent.getBooleanExtra(T3BgNotificationHelper.EXTRA_FROM_BG_NOTIFICATION, false)
    if (!isBgNotif) return null

    val payload = LinkedHashMap<String, String>()
    val keys = arrayOf(
      "canonicalId",
      "category",
      "tab",
      "itemKind",
      "questionId",
      "approvalId",
      "environmentId",
      "threadId",
      "sourceThreadId",
      "deepLink",
    )
    for (key in keys) {
      val value = intent.getStringExtra(key)?.trim()
      if (!value.isNullOrEmpty()) {
        payload[key] = value
      }
    }
    if (payload.isEmpty()) return null
    return payload
  }

  private fun intentDedupKey(intent: Intent, payload: Map<String, String>): String {
    val canonical = payload["canonicalId"] ?: payload["questionId"] ?: payload["approvalId"] ?: ""
    val extra = intent.getStringExtra("sourceThreadId") ?: ""
    return "${intent.action}|$canonical|$extra"
  }

  private fun captureIntent(
    intent: Intent?,
    emitEvent: Boolean,
    storeIfUnconsumed: Boolean = !emitEvent,
  ) {
    val payload = extractTapPayload(intent) ?: return
    val dedupKey = intent?.let { intentDedupKey(it, payload) }
    if (dedupKey != null && dedupKey == lastHandledIntentIdentity && !emitEvent) {
      return
    }
    lastHandledIntentIdentity = dedupKey
    if (storeIfUnconsumed) {
      initialTapPayload = payload
      initialTapConsumed = false
    }
    if (emitEvent) {
      sendEvent("onNotificationTap", payload)
    }
    // Clear the flag on the consumed intent so configuration changes do not replay it.
    intent?.removeExtra(T3BgNotificationHelper.EXTRA_FROM_BG_NOTIFICATION)
    if (intent?.action == T3BgNotificationHelper.ACTION_INFINITY_NOTIFICATION_TAP) {
      intent.action = Intent.ACTION_MAIN
    }
  }

  override fun definition() = ModuleDefinition {
    Name("T3BgNotifications")

    Events("onNotificationTap")

    OnCreate {
      captureIntent(appContext.currentActivity?.intent, emitEvent = false)
    }

    OnActivityEntersForeground {
      // Activity recreation while the process stays alive does not re-run OnCreate;
      // both store (for late-attaching JS) and emit (for already-mounted JS).
      captureIntent(
        appContext.currentActivity?.intent,
        emitEvent = true,
        storeIfUnconsumed = true,
      )
    }

    OnNewIntent { intent ->
      captureIntent(intent, emitEvent = true)
    }

    Function("consumeInitialNotificationTap") {
      if (initialTapPayload == null) {
        val currentIntent = appContext.currentActivity?.intent
        captureIntent(currentIntent, emitEvent = false)
      }
      if (initialTapConsumed) return@Function null
      val payload = initialTapPayload ?: return@Function null
      initialTapConsumed = true
      initialTapPayload = null
      payload
    }

    Function("configure") { config: Map<String, Any?> ->
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function false
      val rawBaseUrl = config["baseUrl"] as? String
      val hasAuthToken = config.containsKey("authToken")
      val rawAuthToken = config["authToken"] as? String
      val rawPrefs = config["preferences"] as? Map<*, *>
      val parsedPrefs = if (rawPrefs != null) {
        BgNotificationPreferences(
          enabled = rawPrefs["enabled"] as? Boolean ?: true,
          questions = rawPrefs["questions"] as? Boolean ?: true,
          approvals = rawPrefs["approvals"] as? Boolean ?: true,
          alerts = rawPrefs["alerts"] as? Boolean ?: true,
          prompts = rawPrefs["prompts"] as? Boolean ?: true,
        )
      } else {
        null
      }
      val locale = config["locale"] as? String
      val hydrated = config["hydrated"] as? Boolean

      val saved = T3BgConfigStore.saveConfig(
        context = context,
        baseUrl = rawBaseUrl,
        hasAuthTokenField = hasAuthToken,
        authToken = rawAuthToken,
        preferences = parsedPrefs,
        locale = locale,
        hydrated = hydrated,
      )
      T3BgNotificationHelper.ensureChannels(context, saved.locale)

      if (
        !saved.preferences.enabled ||
        !saved.preferences.hasAnyCategoryEnabled() ||
        saved.baseUrl.isNullOrBlank() ||
        !T3BgNotificationHelper.hasNotificationPermission(context)
      ) {
        T3BgSyncService.stop(context)
        return@Function false
      }
      true
    }

    Function("clearAuth") {
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function false
      T3BgConfigStore.clearAuth(context)
      T3BgSyncService.stop(context)
      true
    }

    Function("clearAuthPaused") {
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function false
      T3BgConfigStore.clearAuthPaused(context)
      true
    }

    Function("syncSeenIds") { ids: List<String> ->
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function 0
      T3BgConfigStore.mergeSeenIds(context, ids)
    }

    Function("getSeenIds") {
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function emptyList<String>()
      T3BgConfigStore.getSeenIds(context)
    }

    Function("setHydrated") { hydrated: Boolean ->
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function false
      T3BgConfigStore.setHydrated(context, hydrated)
      true
    }

    Function("startService") {
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function false
      T3BgSyncService.startIfAllowed(context)
    }

    Function("stopService") {
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function false
      T3BgSyncService.stop(context)
      true
    }

    Function("isServiceRunning") {
      T3BgSyncService.isRunning()
    }

    Function("isIgnoringBatteryOptimizations") {
      val context = appContext.reactContext ?: appContext.currentActivity ?: return@Function true
      T3BgWatchdogReceiver.isIgnoringBatteryOptimizations(context)
    }

    Function("requestIgnoreBatteryOptimizations") {
      val context = appContext.currentActivity ?: appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return@Function true
      if (T3BgWatchdogReceiver.isIgnoringBatteryOptimizations(context)) return@Function true
      return@Function try {
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
          data = Uri.parse("package:${context.packageName}")
          if (appContext.currentActivity == null) {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
        }
        context.startActivity(intent)
        true
      } catch (_: Exception) {
        try {
          val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
            if (appContext.currentActivity == null) {
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
          }
          context.startActivity(fallback)
          true
        } catch (_: Exception) {
          false
        }
      }
    }
  }
}
