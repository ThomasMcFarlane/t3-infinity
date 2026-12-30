package expo.modules.t3bgnotifications

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Doze-safe watchdog receiver triggered by:
 * - [AlarmManager.setAndAllowWhileIdle] (or exact when permitted) periodic idle ticks,
 * - [Intent.ACTION_BOOT_COMPLETED] after device reboot, and
 * - [Intent.ACTION_MY_PACKAGE_REPLACED] after self-update / APK upgrade.
 *
 * Security & Android 14/15/16 lifecycle guarantees:
 * - Never logs tokens, headers, or credentials.
 * - Non-exported receiver (`android:exported="false"`).
 * - Never starts a foreground service from background on Android 12+ (which throws
 *   ForegroundServiceStartNotAllowedException). Instead, schedules an expedited WorkManager
 *   fallback poll, or triggers an in-process wake/reconnect tick if [T3BgSyncService] is alive.
 */
class T3BgWatchdogReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    when (action) {
      ACTION_DOZE_WATCHDOG,
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_MY_PACKAGE_REPLACED -> {
        val config = T3BgConfigStore.readConfig(context)
        if (
          !config.intendedRunning ||
          !config.preferences.enabled ||
          !config.preferences.hasAnyCategoryEnabled() ||
          config.baseUrl.isNullOrBlank() ||
          !T3BgNotificationHelper.hasNotificationPermission(context)
        ) {
          cancelWatchdog(context)
          T3BgRestartWorker.cancelFallbackPolling(context)
          return
        }

        // Re-arm the next Doze-safe watchdog tick so long screen-off periods keep waking.
        scheduleWatchdog(context)
        T3BgRestartWorker.schedulePeriodicFallback(context)

        val isServiceAlive = T3BgSyncService.requestWakeAndReconnect(reason = action)
        if (!isServiceAlive) {
          // Run a direct background catch-up poll via WorkManager (expedited when allowed)
          // without attempting a forbidden background FGS start. Keep the receiver alive
          // via goAsync() until WorkManager persists the job so AlarmManager's wake lock
          // is not released early.
          val pendingResult = goAsync()
          val finished = AtomicBoolean(false)
          val finishOnce = {
            if (finished.compareAndSet(false, true)) {
              try {
                pendingResult.finish()
              } catch (_: Exception) {
                // Ignore finish() races.
              }
            }
          }
          try {
            val operation = T3BgRestartWorker.scheduleFallbackPoll(
              context,
              delaySeconds = if (action == ACTION_DOZE_WATCHDOG) 1L else 15L,
              expedited = true,
            )
            if (operation != null) {
              operation.result.addListener(
                Runnable { finishOnce() },
                Executor { command -> command.run() },
              )
            } else {
              finishOnce()
            }
          } catch (_: Exception) {
            finishOnce()
          }
        }
      }
    }
  }

  companion object {
    const val ACTION_DOZE_WATCHDOG = "expo.modules.t3bgnotifications.ACTION_DOZE_WATCHDOG"
    private const val REQUEST_CODE_WATCHDOG = 0x5433_444F
    const val WATCHDOG_INTERVAL_MS = 10L * 60L * 1000L // 10 minutes
    const val WAKE_LOCK_TIMEOUT_MS = 25_000L
    const val WAKE_LOCK_TAG = "t3infinity:BgDozePoll"

    fun isIgnoringBatteryOptimizations(context: Context): Boolean {
      return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        pm.isIgnoringBatteryOptimizations(context.packageName)
      } else {
        true
      }
    }

    fun acquireBoundedWakeLock(context: Context, timeoutMs: Long = WAKE_LOCK_TIMEOUT_MS): PowerManager.WakeLock? {
      return try {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return null
        pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG).apply {
          setReferenceCounted(false)
          acquire(timeoutMs.coerceIn(5_000L, 45_000L))
        }
      } catch (_: Exception) {
        null
      }
    }

    fun releaseWakeLock(wakeLock: PowerManager.WakeLock?) {
      if (wakeLock == null) return
      try {
        if (wakeLock.isHeld) wakeLock.release()
      } catch (_: Exception) {
        // Ignore already-released WakeLock races.
      }
    }

    fun scheduleWatchdog(context: Context, delayMs: Long = WATCHDOG_INTERVAL_MS) {
      val appContext = context.applicationContext
      val alarmManager = appContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val pendingIntent = buildWatchdogPendingIntent(appContext, PendingIntent.FLAG_UPDATE_CURRENT) ?: return
      val triggerAtMs = SystemClock.elapsedRealtime() + delayMs.coerceAtLeast(60_000L)
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          if (alarmManager.canScheduleExactAlarms()) {
            alarmManager.setExactAndAllowWhileIdle(
              AlarmManager.ELAPSED_REALTIME_WAKEUP,
              triggerAtMs,
              pendingIntent,
            )
          } else {
            alarmManager.setAndAllowWhileIdle(
              AlarmManager.ELAPSED_REALTIME_WAKEUP,
              triggerAtMs,
              pendingIntent,
            )
          }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          alarmManager.setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            triggerAtMs,
            pendingIntent,
          )
        } else {
          alarmManager.set(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            triggerAtMs,
            pendingIntent,
          )
        }
      } catch (_: SecurityException) {
        try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            alarmManager.setAndAllowWhileIdle(
              AlarmManager.ELAPSED_REALTIME_WAKEUP,
              triggerAtMs,
              pendingIntent,
            )
          } else {
            alarmManager.set(
              AlarmManager.ELAPSED_REALTIME_WAKEUP,
              triggerAtMs,
              pendingIntent,
            )
          }
        } catch (_: Exception) {
          // Ignore alarm scheduling failures on restricted ROMs.
        }
      } catch (_: Exception) {
        // Ignore alarm scheduling failures.
      }
    }

    fun cancelWatchdog(context: Context) {
      val appContext = context.applicationContext
      val alarmManager = appContext.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val pendingIntent = buildWatchdogPendingIntent(appContext, PendingIntent.FLAG_NO_CREATE) ?: return
      try {
        alarmManager.cancel(pendingIntent)
        pendingIntent.cancel()
      } catch (_: Exception) {
        // Ignore cancellation errors.
      }
    }

    private fun buildWatchdogPendingIntent(context: Context, flag: Int): PendingIntent? {
      val intent = Intent(context, T3BgWatchdogReceiver::class.java).apply {
        action = ACTION_DOZE_WATCHDOG
      }
      return try {
        PendingIntent.getBroadcast(
          context,
          REQUEST_CODE_WATCHDOG,
          intent,
          flag or PendingIntent.FLAG_IMMUTABLE,
        )
      } catch (_: Exception) {
        null
      }
    }
  }
}
