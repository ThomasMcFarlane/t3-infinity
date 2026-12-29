package expo.modules.t3bgnotifications

import android.content.Context
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * WorkManager backoff restart worker scheduled when Android 15+ invokes
 * [T3BgSyncService.onTimeout] for a `dataSync` foreground service.
 */
class T3BgRestartWorker(
  appContext: Context,
  workerParams: WorkerParameters
) : Worker(appContext, workerParams) {

  override fun doWork(): Result {
    val config = T3BgConfigStore.readConfig(applicationContext)
    if (
      !config.preferences.enabled ||
      !config.preferences.hasAnyCategoryEnabled() ||
      config.baseUrl.isNullOrBlank() ||
      config.authPaused ||
      !T3BgNotificationHelper.hasNotificationPermission(applicationContext)
    ) {
      return Result.success()
    }
    T3BgSyncService.startIfAllowed(applicationContext)
    return Result.success()
  }

  companion object {
    private const val UNIQUE_WORK_NAME = "t3_bg_notifications_restart"
    private const val DEFAULT_DELAY_SECONDS = 60L

    fun scheduleRestart(context: Context, delaySeconds: Long = DEFAULT_DELAY_SECONDS) {
      val safeDelay = delaySeconds.coerceIn(15L, 900L)
      val request = OneTimeWorkRequestBuilder<T3BgRestartWorker>()
        .setInitialDelay(safeDelay, TimeUnit.SECONDS)
        .build()
      try {
        WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
          UNIQUE_WORK_NAME,
          ExistingWorkPolicy.REPLACE,
          request
        )
      } catch (_: Exception) {
        // Ignore WorkManager scheduling errors during shutdown.
      }
    }

    fun cancelScheduledRestart(context: Context) {
      try {
        WorkManager.getInstance(context.applicationContext).cancelUniqueWork(UNIQUE_WORK_NAME)
      } catch (_: Exception) {
        // Ignore cancellation errors.
      }
    }
  }
}
