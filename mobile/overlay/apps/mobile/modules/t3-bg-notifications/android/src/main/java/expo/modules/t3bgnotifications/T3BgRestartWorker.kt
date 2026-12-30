package expo.modules.t3bgnotifications

import android.content.Context
import android.os.Build
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.Operation
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.net.HttpURLConnection
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * WorkManager fallback poller scheduled when Android 15+ (`targetSdkVersion 36`) invokes
 * [T3BgSyncService.onTimeout] for a `dataSync` foreground service (6-hour quota) or when
 * background sync enters an auth retry backoff.
 *
 * Never attempts to start a `dataSync` foreground service from background (which Android
 * 12+/15 blocks). Instead, polls Momento directly inside WorkManager and maintains a
 * periodic fallback poll until the user next opens the app.
 */
class T3BgRestartWorker(
  appContext: Context,
  workerParams: WorkerParameters,
) : Worker(appContext, workerParams) {

  private val stopped = AtomicBoolean(false)
  private val activeConnection = AtomicReference<HttpURLConnection?>(null)

  override fun onStopped() {
    stopped.set(true)
    activeConnection.getAndSet(null)?.let { conn ->
      try {
        conn.disconnect()
      } catch (_: Exception) {
        // Ignore disconnect errors on stop.
      }
    }
    super.onStopped()
  }

  override fun doWork(): Result {
    val config = T3BgConfigStore.readConfig(applicationContext)
    if (
      !config.intendedRunning ||
      !config.preferences.enabled ||
      !config.preferences.hasAnyCategoryEnabled() ||
      config.baseUrl.isNullOrBlank() ||
      !T3BgNotificationHelper.hasNotificationPermission(applicationContext)
    ) {
      cancelFallbackPolling(applicationContext)
      return Result.success()
    }

    val nowMs = System.currentTimeMillis()
    if (T3BgConfigStore.isAuthPausedActive(applicationContext, nowMs)) {
      val remainingSec = ((config.authRetryAfterMs - nowMs) / 1000L).coerceIn(60L, 900L)
      scheduleFallbackPoll(applicationContext, remainingSec)
      return Result.success()
    }

    val baseUrl = config.baseUrl ?: return Result.success()
    val wakeLock = T3BgWatchdogReceiver.acquireBoundedWakeLock(applicationContext)
    val result = try {
      T3BgMomentoClient.pollQuestions(
        context = applicationContext,
        baseUrl = baseUrl,
        config = config,
        stopped = stopped,
        connectionRef = activeConnection,
      )
    } finally {
      T3BgWatchdogReceiver.releaseWakeLock(wakeLock)
    }

    return when (result) {
      T3BgMomentoClient.PollResult.OK -> {
        schedulePeriodicFallback(applicationContext)
        T3BgWatchdogReceiver.scheduleWatchdog(applicationContext)
        Result.success()
      }
      T3BgMomentoClient.PollResult.RETRY -> {
        Result.retry()
      }
      T3BgMomentoClient.PollResult.AUTH_PAUSED -> {
        scheduleFallbackPoll(applicationContext, AUTH_RETRY_DELAY_SECONDS)
        Result.success()
      }
      T3BgMomentoClient.PollResult.STOPPED -> {
        Result.success()
      }
    }
  }

  companion object {
    private const val UNIQUE_ONETIME_WORK_NAME = "t3_bg_notifications_fallback_once"
    private const val UNIQUE_PERIODIC_WORK_NAME = "t3_bg_notifications_fallback_periodic"
    private const val DEFAULT_DELAY_SECONDS = 60L
    private const val AUTH_RETRY_DELAY_SECONDS = 900L
    private const val PERIODIC_INTERVAL_MINUTES = 15L

    private fun networkConstraints(): Constraints {
      return Constraints.Builder()
        .setRequiredNetworkType(NetworkType.CONNECTED)
        .build()
    }

    fun enqueueExpeditedPoll(context: Context): Operation? {
      return scheduleFallbackPoll(context, delaySeconds = 1L, expedited = true)
    }

    fun scheduleFallbackPoll(
      context: Context,
      delaySeconds: Long = DEFAULT_DELAY_SECONDS,
      expedited: Boolean = false,
    ): Operation? {
      val safeDelay = delaySeconds.coerceIn(1L, 900L)
      val builder = OneTimeWorkRequestBuilder<T3BgRestartWorker>()
        .setConstraints(networkConstraints())
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30L, TimeUnit.SECONDS)
      if (expedited && safeDelay <= 1L) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          builder.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        }
      } else {
        builder.setInitialDelay(safeDelay.coerceIn(15L, 900L), TimeUnit.SECONDS)
      }
      val request = builder.build()
      return try {
        WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
          UNIQUE_ONETIME_WORK_NAME,
          ExistingWorkPolicy.REPLACE,
          request,
        )
      } catch (_: Exception) {
        // Ignore WorkManager scheduling errors during shutdown.
        null
      }
    }

    fun schedulePeriodicFallback(context: Context) {
      val request = PeriodicWorkRequestBuilder<T3BgRestartWorker>(
        PERIODIC_INTERVAL_MINUTES,
        TimeUnit.MINUTES,
      )
        .setConstraints(networkConstraints())
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30L, TimeUnit.SECONDS)
        .build()
      try {
        WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
          UNIQUE_PERIODIC_WORK_NAME,
          ExistingPeriodicWorkPolicy.KEEP,
          request,
        )
      } catch (_: Exception) {
        // Ignore WorkManager scheduling errors during shutdown.
      }
    }

    fun cancelFallbackPolling(context: Context) {
      try {
        val wm = WorkManager.getInstance(context.applicationContext)
        wm.cancelUniqueWork(UNIQUE_ONETIME_WORK_NAME)
        wm.cancelUniqueWork(UNIQUE_PERIODIC_WORK_NAME)
      } catch (_: Exception) {
        // Ignore cancellation errors.
      }
    }
  }
}
