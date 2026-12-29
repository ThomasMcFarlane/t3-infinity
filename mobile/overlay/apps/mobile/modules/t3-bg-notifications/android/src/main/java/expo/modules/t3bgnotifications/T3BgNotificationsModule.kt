package expo.modules.t3bgnotifications

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class T3BgNotificationsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3BgNotifications")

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
  }
}
