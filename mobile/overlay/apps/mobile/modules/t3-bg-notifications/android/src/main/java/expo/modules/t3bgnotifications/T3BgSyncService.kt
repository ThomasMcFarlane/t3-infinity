package expo.modules.t3bgnotifications

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.content.ContextCompat
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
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
 * - Backs off on transient 401/403 and recovers via WorkManager retry or foreground resume.
 * - Handles Android 15 (API 35+) `onTimeout(startId, fgsType)` by stopping cleanly and
 *   scheduling direct WorkManager fallback polling in [T3BgRestartWorker] (never trying
 *   to restart a `dataSync` FGS from background).
 * - Filters heartbeat/draft/expired SSE noise and debounces SSE-triggered polls.
 * - Uses separate connection references for SSE stream vs nested HTTP polls.
 * - Tracks `shouldRun` / `pendingStop` and awaits in-flight poll completion on stop so
 *   foreground resume never races with background delivery.
 */
class T3BgSyncService : Service() {
  private val stopped = AtomicBoolean(false)
  private val workerStarted = AtomicBoolean(false)
  private val activeStreamConnection = AtomicReference<HttpURLConnection?>(null)
  private val activePollConnections = ConcurrentHashMap<HttpURLConnection, Long>()
  private val executor = Executors.newSingleThreadExecutor()
  private val debounceExecutor = Executors.newSingleThreadScheduledExecutor()
  private val debounceLock = Any()
  private var pendingDebounceTask: ScheduledFuture<*>? = null
  private val retryPollTask = AtomicReference<ScheduledFuture<*>?>(null)
  private var pendingWakeLock: PowerManager.WakeLock? = null
  private var debounceGeneration: Long = 0L
  private val backoffLock = Object()
  @Volatile
  private var backoffWakeRequested = false
  private var ssePollPending: Boolean = false
  private val sseRetryPending = AtomicBoolean(false)
  private val forceReconnectPending = AtomicBoolean(false)
  private val receiversRegistered = AtomicBoolean(false)
  private val networkCallbackRegistered = AtomicBoolean(false)
  @Volatile
  private var lastNetworkRecoveryAtMs: Long = 0L
  @Volatile
  private var inFlightPollLatch: CountDownLatch? = null
  @Volatile
  private var lastEventId: String? = null
  @Volatile
  private var lastPollAtMs: Long = 0L
  @Volatile
  private var lastStreamActivityAtMs: Long = 0L

  private val systemStateReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (stopped.get()) return
      when (intent?.action) {
        PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED -> {
          val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
          val inIdle = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && pm?.isDeviceIdleMode == true
          if (!inIdle) {
            // Exited Deep Doze or entered maintenance window: tear down stale socket and catch up.
            wakeAndReconnect(forcePoll = true)
          }
        }
        Intent.ACTION_SCREEN_ON -> {
          val now = System.currentTimeMillis()
          if (now - lastStreamActivityAtMs > STALE_STREAM_THRESHOLD_MS || now - lastPollAtMs > POLL_INTERVAL_MS) {
            wakeAndReconnect(forcePoll = true)
          }
        }
        PowerManager.ACTION_POWER_SAVE_MODE_CHANGED -> {
          wakeAndReconnect(forcePoll = false)
        }
      }
    }
  }

  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      if (stopped.get()) return
      val now = System.currentTimeMillis()
      if (now - lastNetworkRecoveryAtMs < NETWORK_RECOVERY_DEBOUNCE_MS) return
      lastNetworkRecoveryAtMs = now
      wakeAndReconnect(forcePoll = true)
    }

    override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
      if (stopped.get()) return
      val hasInternet =
        networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
          networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
      if (!hasInternet) return
      val now = System.currentTimeMillis()
      if (now - lastStreamActivityAtMs > STALE_STREAM_THRESHOLD_MS) {
        if (now - lastNetworkRecoveryAtMs < NETWORK_RECOVERY_DEBOUNCE_MS) return
        lastNetworkRecoveryAtMs = now
        wakeAndReconnect(forcePoll = true)
      }
    }

    override fun onLost(network: Network) {
      if (stopped.get()) return
      // Tear down potentially half-open socket immediately when the network drops.
      disconnectStream()
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    activeInstance.set(this)
    registerDozeAndNetworkHooks()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action ?: ACTION_START
    val config = T3BgConfigStore.readConfig(this)

    // Always call startForeground(...) BEFORE any early stopSelf() return to prevent
    // Android 15 (API 35+) ActiveServices.bringDownServiceLocked FGS crashes.
    val promoted = promoteToForeground(config.locale)
    synchronized(lifecycleLock) {
      startPending.set(false)
    }
    if (!promoted) {
      if (config.intendedRunning && shouldKeepRunningIgnoringAuthPause(config)) {
        T3BgRestartWorker.schedulePeriodicFallback(this)
        T3BgRestartWorker.scheduleFallbackPoll(this, FALLBACK_INITIAL_DELAY_SECONDS)
      }
      stopSelfCleanly(startId)
      return START_NOT_STICKY
    }

    val isIntended = config.intendedRunning
    if (action == ACTION_STOP || pendingStop.get() || !isIntended) {
      stopSelfCleanly(startId)
      return START_NOT_STICKY
    }

    if (!shouldKeepRunning(config)) {
      stopSelfCleanly(startId)
      return START_NOT_STICKY
    }

    synchronized(lifecycleLock) {
      shouldRun.set(true)
    }
    T3BgRestartWorker.schedulePeriodicFallback(this)
    T3BgWatchdogReceiver.scheduleWatchdog(this)

    stopped.set(false)
    running.set(true)
    if (workerStarted.compareAndSet(false, true)) {
      executor.execute { runSyncLoop() }
    } else if (action == ACTION_REFRESH_CONFIG) {
      // Interrupt active SSE read and any in-flight poll so new origin/token/prefs take effect quickly.
      disconnectPoll()
      wakeAndReconnect(forcePoll = true)
    }
    return START_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    stopped.set(true)
    running.set(false)
    signalBackoffWake()
    cancelPendingDebounce()
    releasePendingWakeLock()
    disconnectStream()
    disconnectPoll()
    val config = T3BgConfigStore.readConfig(this)
    if (shouldKeepRunningIgnoringAuthPause(config)) {
      T3BgRestartWorker.schedulePeriodicFallback(this)
      T3BgRestartWorker.scheduleFallbackPoll(this, FALLBACK_INITIAL_DELAY_SECONDS)
      T3BgWatchdogReceiver.scheduleWatchdog(this)
    }
    stopSelfCleanly(startId)
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    val config = T3BgConfigStore.readConfig(this)
    if (shouldKeepRunningIgnoringAuthPause(config)) {
      T3BgRestartWorker.schedulePeriodicFallback(this)
      T3BgRestartWorker.scheduleFallbackPoll(this, FALLBACK_INITIAL_DELAY_SECONDS)
      T3BgWatchdogReceiver.scheduleWatchdog(this)
    }
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    stopped.set(true)
    running.set(false)
    workerStarted.set(false)
    activeInstance.compareAndSet(this, null)
    unregisterDozeAndNetworkHooks()
    signalBackoffWake()
    cancelPendingDebounce()
    releasePendingWakeLock()
    disconnectStream()
    disconnectPoll()
    debounceExecutor.shutdownNow()
    executor.shutdownNow()
    super.onDestroy()
  }

  private fun registerDozeAndNetworkHooks() {
    if (receiversRegistered.compareAndSet(false, true)) {
      try {
        val filter = IntentFilter().apply {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
          }
          addAction(Intent.ACTION_SCREEN_ON)
          addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
        }
        ContextCompat.registerReceiver(
          this,
          systemStateReceiver,
          filter,
          ContextCompat.RECEIVER_NOT_EXPORTED,
        )
      } catch (_: Exception) {
        receiversRegistered.set(false)
      }
    }

    if (networkCallbackRegistered.compareAndSet(false, true)) {
      try {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        if (cm != null) {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            cm.registerDefaultNetworkCallback(networkCallback)
          } else {
            val request = NetworkRequest.Builder()
              .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
              .build()
            cm.registerNetworkCallback(request, networkCallback)
          }
        } else {
          networkCallbackRegistered.set(false)
        }
      } catch (_: Exception) {
        networkCallbackRegistered.set(false)
      }
    }
  }

  private fun unregisterDozeAndNetworkHooks() {
    if (receiversRegistered.compareAndSet(true, false)) {
      try {
        unregisterReceiver(systemStateReceiver)
      } catch (_: Exception) {
        // Ignore receiver unregister race.
      }
    }
    if (networkCallbackRegistered.compareAndSet(true, false)) {
      try {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        cm?.unregisterNetworkCallback(networkCallback)
      } catch (_: Exception) {
        // Ignore network callback unregister race.
      }
    }
  }

  private fun wakeAndReconnect(
    forcePoll: Boolean,
    immediate: Boolean = false,
    wakeLock: PowerManager.WakeLock? = null,
  ): Boolean {
    if (stopped.get()) {
      T3BgWatchdogReceiver.releaseWakeLock(wakeLock)
      return false
    }
    if (forcePoll) {
      forceReconnectPending.set(true)
    }
    // Interrupt any active backoff wait so reconnect runs immediately.
    signalBackoffWake()
    // Tear down stale/half-open SSE socket so runSyncLoop immediately wakes,
    // executes a catch-up poll, and opens a fresh stream.
    disconnectStream()
    // Break any frozen in-flight poll socket whose elapsed age exceeds STALE_POLL_THRESHOLD_MS.
    disconnectStalePolls()
    if (forcePoll) {
      val config = T3BgConfigStore.readConfig(this)
      val baseUrl = config.baseUrl
      if (!baseUrl.isNullOrBlank() && shouldKeepRunning(config)) {
        val delayMs = if (immediate) 0L else SSE_POLL_DEBOUNCE_MS
        return scheduleDebouncedPoll(
          baseUrl = baseUrl,
          delayMs = delayMs,
          immediate = immediate,
          wakeLock = wakeLock,
        )
      }
    }
    T3BgWatchdogReceiver.releaseWakeLock(wakeLock)
    return false
  }

  private fun promoteToForeground(locale: String): Boolean {
    val notification = T3BgNotificationHelper.buildForegroundNotification(this, locale)
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          T3BgNotificationHelper.FOREGROUND_NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
        )
      } else {
        startForeground(T3BgNotificationHelper.FOREGROUND_NOTIFICATION_ID, notification)
      }
      true
    } catch (_: Exception) {
      // Foreground promotion may fail if started outside allowed OS window.
      false
    }
  }

  private fun requestStopAndAwait(timeoutMs: Long) {
    stopped.set(true)
    running.set(false)
    signalBackoffWake()
    cancelPendingDebounce()
    releasePendingWakeLock()
    disconnectStream()
    disconnectPoll()
    val latch = inFlightPollLatch
    if (latch != null) {
      try {
        latch.await(timeoutMs, TimeUnit.MILLISECONDS)
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
      }
    }
  }

  private fun stopSelfCleanly(startId: Int? = null) {
    stopped.set(true)
    running.set(false)
    signalBackoffWake()
    cancelPendingDebounce()
    releasePendingWakeLock()
    disconnectStream()
    disconnectPoll()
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

  private fun disconnectStream() {
    activeStreamConnection.getAndSet(null)?.let { conn ->
      try {
        conn.disconnect()
      } catch (_: Exception) {
        // Ignore disconnect errors.
      }
    }
  }

  private fun registerPollConnection(connection: HttpURLConnection) {
    activePollConnections[connection] = SystemClock.elapsedRealtime()
  }

  private fun unregisterPollConnection(connection: HttpURLConnection) {
    activePollConnections.remove(connection)
  }

  private fun disconnectStalePolls(nowElapsedMs: Long = SystemClock.elapsedRealtime()) {
    val stale = ArrayList<HttpURLConnection>()
    val iterator = activePollConnections.entries.iterator()
    while (iterator.hasNext()) {
      val entry = iterator.next()
      if (nowElapsedMs - entry.value > STALE_POLL_THRESHOLD_MS) {
        if (activePollConnections.remove(entry.key, entry.value)) {
          stale.add(entry.key)
        }
      }
    }
    for (conn in stale) {
      try {
        conn.disconnect()
      } catch (_: Exception) {
        // Ignore disconnect errors.
      }
    }
  }

  private fun disconnectPoll() {
    val toDisconnect = ArrayList<HttpURLConnection>()
    val iterator = activePollConnections.entries.iterator()
    while (iterator.hasNext()) {
      val entry = iterator.next()
      if (activePollConnections.remove(entry.key, entry.value)) {
        toDisconnect.add(entry.key)
      }
    }
    for (conn in toDisconnect) {
      try {
        conn.disconnect()
      } catch (_: Exception) {
        // Ignore disconnect errors.
      }
    }
  }

  private fun releasePendingWakeLock() {
    val lockToRelease = synchronized(debounceLock) {
      val lock = pendingWakeLock
      pendingWakeLock = null
      lock
    }
    T3BgWatchdogReceiver.releaseWakeLock(lockToRelease)
  }

  private fun signalBackoffWake() {
    synchronized(backoffLock) {
      backoffWakeRequested = true
      backoffLock.notifyAll()
    }
  }

  private fun waitInterruptible(delayMs: Long) {
    val deadline = SystemClock.elapsedRealtime() + delayMs
    synchronized(backoffLock) {
      while (!stopped.get() && !backoffWakeRequested) {
        val remaining = deadline - SystemClock.elapsedRealtime()
        if (remaining <= 0L) break
        backoffLock.wait(remaining)
      }
      backoffWakeRequested = false
    }
  }

  private fun cancelPendingDebounce() {
    val toCancel: ScheduledFuture<*>?
    val lockToRelease: PowerManager.WakeLock?
    synchronized(debounceLock) {
      ssePollPending = false
      debounceGeneration++
      toCancel = pendingDebounceTask
      pendingDebounceTask = null
      lockToRelease = pendingWakeLock
      pendingWakeLock = null
    }
    toCancel?.cancel(false)
    T3BgWatchdogReceiver.releaseWakeLock(lockToRelease)
    cancelPendingRetryPoll()
  }

  private fun cancelPendingRetryPoll() {
    sseRetryPending.set(false)
    retryPollTask.getAndSet(null)?.cancel(false)
  }

  private fun shouldKeepRunningIgnoringAuthPause(config: BgConfigSnapshot): Boolean {
    return !pendingStop.get() &&
      config.intendedRunning &&
      config.preferences.enabled &&
      config.preferences.hasAnyCategoryEnabled() &&
      !config.baseUrl.isNullOrBlank() &&
      T3BgNotificationHelper.hasNotificationPermission(this)
  }

  private fun shouldKeepRunning(config: BgConfigSnapshot): Boolean {
    return shouldKeepRunningIgnoringAuthPause(config) &&
      !T3BgConfigStore.isAuthPausedActive(this)
  }

  private fun onAuthFailure(message: String) {
    T3BgRestartWorker.scheduleFallbackPoll(this, AUTH_RETRY_DELAY_SECONDS)
    stopSelfCleanly()
  }

  private fun executePollWithLatch(
    baseUrl: String,
    config: BgConfigSnapshot,
  ): T3BgMomentoClient.PollResult {
    val latch = CountDownLatch(1)
    inFlightPollLatch = latch
    val wakeLock = T3BgWatchdogReceiver.acquireBoundedWakeLock(this)
    return try {
      T3BgMomentoClient.pollQuestions(
        context = this,
        baseUrl = baseUrl,
        config = config,
        stopped = stopped,
        onConnectionOpened = { conn -> registerPollConnection(conn) },
        onConnectionClosed = { conn -> unregisterPollConnection(conn) },
        onAuthFailure = { msg -> onAuthFailure(msg) },
      )
    } finally {
      T3BgWatchdogReceiver.releaseWakeLock(wakeLock)
      latch.countDown()
      if (inFlightPollLatch === latch) {
        inFlightPollLatch = null
      }
    }
  }

  private fun runSyncLoop() {
    var failures = 0
    var sseBackoffUntilMs = 0L
    try {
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
          val forced = forceReconnectPending.getAndSet(false)
          if (forced || now - lastPollAtMs >= POLL_INTERVAL_MS || !config.hydrated) {
            when (executePollWithLatch(baseUrl, config)) {
              T3BgMomentoClient.PollResult.OK -> {
                lastPollAtMs = System.currentTimeMillis()
                cancelPendingRetryPoll()
                failures = 0
              }
              T3BgMomentoClient.PollResult.RETRY -> {
                if (stopped.get()) return
                sleepBackoff(failures++)
                continue
              }
              T3BgMomentoClient.PollResult.AUTH_PAUSED -> {
                stopSelfCleanly()
                return
              }
              T3BgMomentoClient.PollResult.STOPPED -> {
                stopSelfCleanly()
                return
              }
            }
          }

          if (System.currentTimeMillis() < sseBackoffUntilMs) {
            waitInterruptible(POLL_INTERVAL_MS)
            continue
          }

          when (streamEvents(baseUrl)) {
            StreamResult.AUTH_PAUSED -> {
              stopSelfCleanly()
              return
            }
            StreamResult.CLEAN_EOF -> {
              failures = 0
              sleepBackoff(0)
            }
            StreamResult.INVALID_REQUEST -> {
              // HTTP 400 is non-transient: pause SSE stream requests and keep fallback polling.
              sseBackoffUntilMs = System.currentTimeMillis() + SSE_INVALID_REQUEST_BACKOFF_MS
              failures = 0
              waitInterruptible(POLL_INTERVAL_MS)
            }
            StreamResult.RETRY -> {
              if (stopped.get()) return
              sleepBackoff(failures++)
            }
            StreamResult.STOPPED -> {
              stopSelfCleanly()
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
    } finally {
      workerStarted.set(false)
      running.set(false)
      stopSelfCleanly()
    }
  }

  private enum class StreamResult {
    STOPPED,
    AUTH_PAUSED,
    CLEAN_EOF,
    INVALID_REQUEST,
    RETRY,
  }

  private fun scheduleDebouncedPoll(
    baseUrl: String,
    delayMs: Long = SSE_POLL_DEBOUNCE_MS,
    immediate: Boolean = false,
    wakeLock: PowerManager.WakeLock? = null,
  ): Boolean {
    if (stopped.get()) {
      T3BgWatchdogReceiver.releaseWakeLock(wakeLock)
      return false
    }
    var cancelledTask: ScheduledFuture<*>? = null
    var prevWakeLock: PowerManager.WakeLock? = null
    val scheduled: Boolean
    synchronized(debounceLock) {
      if (stopped.get()) {
        T3BgWatchdogReceiver.releaseWakeLock(wakeLock)
        return false
      }
      if (ssePollPending && !immediate) {
        T3BgWatchdogReceiver.releaseWakeLock(wakeLock)
        return false
      }
      // If an immediate watchdog tick arrives while a debounced poll is pending,
      // preempt the pending task and hand ownership of the new WakeLock to the
      // immediate poll without releasing the newly passed WakeLock.
      if (ssePollPending && immediate) {
        cancelledTask = pendingDebounceTask
        pendingDebounceTask = null
        prevWakeLock = pendingWakeLock
        pendingWakeLock = null
      }
      ssePollPending = true
      val taskGeneration = ++debounceGeneration
      if (wakeLock != null) {
        val existing = pendingWakeLock
        pendingWakeLock = wakeLock
        if (existing != null && existing !== wakeLock) {
          prevWakeLock = existing
        }
      }
      val effectiveDelayMs = if (immediate) 0L else delayMs.coerceAtLeast(0L)
      val future = try {
        debounceExecutor.schedule(
          {
            val taskWakeLock = synchronized(debounceLock) {
              if (taskGeneration != debounceGeneration) {
                return@schedule
              }
              ssePollPending = false
              pendingDebounceTask = null
              val lock = pendingWakeLock
              pendingWakeLock = null
              lock
            }
            try {
              if (stopped.get()) return@schedule
              val latestConfig = T3BgConfigStore.readConfig(this)
              if (!shouldKeepRunning(latestConfig)) {
                stopSelfCleanly()
                return@schedule
              }
              when (executePollWithLatch(baseUrl, latestConfig)) {
                T3BgMomentoClient.PollResult.OK -> {
                  lastPollAtMs = System.currentTimeMillis()
                  cancelPendingRetryPoll()
                }
                T3BgMomentoClient.PollResult.AUTH_PAUSED,
                T3BgMomentoClient.PollResult.STOPPED -> {
                  stopSelfCleanly()
                }
                T3BgMomentoClient.PollResult.RETRY -> {
                  if (immediate) {
                    T3BgRestartWorker.enqueueExpeditedPoll(this)
                  } else {
                    scheduleSsePollRetry(baseUrl, 0)
                  }
                }
              }
            } finally {
              T3BgWatchdogReceiver.releaseWakeLock(taskWakeLock)
            }
          },
          effectiveDelayMs,
          TimeUnit.MILLISECONDS,
        )
      } catch (_: Exception) {
        if (taskGeneration == debounceGeneration) {
          ssePollPending = false
          pendingDebounceTask = null
        }
        releasePendingWakeLock()
        T3BgWatchdogReceiver.releaseWakeLock(wakeLock)
        null
      }
      if (future != null) {
        pendingDebounceTask = future
        scheduled = true
      } else {
        scheduled = false
      }
    }
    cancelledTask?.cancel(false)
    if (prevWakeLock != null && prevWakeLock !== wakeLock) {
      T3BgWatchdogReceiver.releaseWakeLock(prevWakeLock)
    }
    return scheduled
  }

  private fun scheduleSsePollRetry(baseUrl: String, attempt: Int) {
    if (stopped.get() || attempt >= MAX_SSE_POLL_RETRIES) return
    if (!sseRetryPending.compareAndSet(false, true)) return
    val delayMs = minOf(MAX_SSE_RETRY_DELAY_MS, SSE_RETRY_BACKOFF_MS * (attempt + 1))
    val future = try {
      debounceExecutor.schedule(
        {
          sseRetryPending.set(false)
          if (stopped.get()) return@schedule
          val latestConfig = T3BgConfigStore.readConfig(this)
          if (!shouldKeepRunning(latestConfig)) {
            stopSelfCleanly()
            return@schedule
          }
          when (executePollWithLatch(baseUrl, latestConfig)) {
            T3BgMomentoClient.PollResult.OK -> {
              lastPollAtMs = System.currentTimeMillis()
              cancelPendingRetryPoll()
            }
            T3BgMomentoClient.PollResult.AUTH_PAUSED,
            T3BgMomentoClient.PollResult.STOPPED -> {
              stopSelfCleanly()
            }
            T3BgMomentoClient.PollResult.RETRY -> {
              scheduleSsePollRetry(baseUrl, attempt + 1)
            }
          }
        },
        delayMs,
        TimeUnit.MILLISECONDS,
      )
    } catch (_: Exception) {
      sseRetryPending.set(false)
      null
    }
    if (future != null) {
      retryPollTask.set(future)
    }
  }

  private fun streamEvents(baseUrl: String): StreamResult {
    val token = T3BgMomentoClient.ensureToken(
      context = this,
      baseUrl = baseUrl,
      forceRefresh = false,
      stopped = stopped,
      onConnectionOpened = { conn -> registerPollConnection(conn) },
      onConnectionClosed = { conn -> unregisterPollConnection(conn) },
      onAuthFailure = { msg -> onAuthFailure(msg) },
    )
    if (stopped.get()) return StreamResult.STOPPED
    if (token == null) {
      return if (T3BgConfigStore.isAuthPausedActive(this)) {
        StreamResult.AUTH_PAUSED
      } else {
        StreamResult.RETRY
      }
    }

    var connection: HttpURLConnection? = null
    return try {
      val url = URL("$baseUrl/api/v1/events/stream?types=${T3BgMomentoClient.SSE_EVENT_TYPES_QUERY}")
      connection = (url.openConnection() as HttpURLConnection).apply {
        instanceFollowRedirects = false
        connectTimeout = T3BgMomentoClient.CONNECT_TIMEOUT_MS
        readTimeout = SSE_READ_TIMEOUT_MS
        requestMethod = "GET"
        setRequestProperty("Accept", "text/event-stream")
        setRequestProperty("Cache-Control", "no-cache")
        setRequestProperty("Authorization", "Bearer $token")
        setRequestProperty("X-Momento-Client", T3BgMomentoClient.CLIENT_HEADER)
        val savedEventId = lastEventId
        if (!savedEventId.isNullOrBlank()) {
          setRequestProperty("Last-Event-ID", savedEventId)
        }
      }
      activeStreamConnection.set(connection)
      val code = connection.responseCode
      if (code == 401 || code == 403) {
        activeStreamConnection.compareAndSet(connection, null)
        connection.disconnect()
        connection = null
        val refreshed = T3BgMomentoClient.ensureToken(
          context = this,
          baseUrl = baseUrl,
          forceRefresh = true,
          stopped = stopped,
          onConnectionOpened = { conn -> registerPollConnection(conn) },
          onConnectionClosed = { conn -> unregisterPollConnection(conn) },
          onAuthFailure = { msg -> onAuthFailure(msg) },
        )
        if (refreshed == null && T3BgConfigStore.isAuthPausedActive(this)) {
          return StreamResult.AUTH_PAUSED
        }
        return StreamResult.RETRY
      }
      if (code == 400) {
        return StreamResult.INVALID_REQUEST
      }
      if (code !in 200..299) {
        return StreamResult.RETRY
      }

      BufferedReader(InputStreamReader(connection.inputStream, StandardCharsets.UTF_8)).use { reader ->
        lastStreamActivityAtMs = System.currentTimeMillis()
        var currentEventType: String? = null
        val dataBuilder = StringBuilder()
        var hasData = false
        while (!stopped.get() && !Thread.currentThread().isInterrupted) {
          val line = reader.readLine() ?: break
          lastStreamActivityAtMs = System.currentTimeMillis()
          when {
            line.startsWith("id:") -> {
              val value = line.substring(3).trim()
              if (value.isNotEmpty()) lastEventId = value
            }
            line.startsWith("event:") -> {
              currentEventType = line.substring(6).trim()
            }
            line.startsWith("data:") -> {
              hasData = true
              if (dataBuilder.isNotEmpty()) dataBuilder.append('\n')
              dataBuilder.append(line.substring(5).trim())
            }
            line.isEmpty() -> {
              if (hasData) {
                val eventType = currentEventType
                val dataPayload = dataBuilder.toString()
                hasData = false
                currentEventType = null
                dataBuilder.setLength(0)

                if (!T3BgMomentoClient.shouldIgnoreSseEvent(eventType, dataPayload)) {
                  scheduleDebouncedPoll(baseUrl)
                }
              } else {
                currentEventType = null
                dataBuilder.setLength(0)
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
        activeStreamConnection.compareAndSet(connection, null)
        connection.disconnect()
      }
    }
  }

  private fun sleepBackoff(attempt: Int) {
    val exp = attempt.coerceIn(0, 6)
    val baseMs = minOf(MAX_BACKOFF_MS, BASE_BACKOFF_MS shl exp)
    val jitterMs = Random.nextLong(0L, JITTER_MS)
    waitInterruptible(minOf(MAX_BACKOFF_MS, baseMs + jitterMs))
  }

  companion object {
    const val ACTION_START = "expo.modules.t3bgnotifications.ACTION_START"
    const val ACTION_STOP = "expo.modules.t3bgnotifications.ACTION_STOP"
    const val ACTION_REFRESH_CONFIG = "expo.modules.t3bgnotifications.ACTION_REFRESH_CONFIG"

    private const val SSE_READ_TIMEOUT_MS = 65_000
    private const val STALE_STREAM_THRESHOLD_MS = 90_000L
    private const val STALE_POLL_THRESHOLD_MS = 20_000L
    private const val NETWORK_RECOVERY_DEBOUNCE_MS = 3_000L
    private const val POLL_INTERVAL_MS = 30_000L
    private const val SSE_POLL_DEBOUNCE_MS = 750L
    private const val SSE_RETRY_BACKOFF_MS = 12_000L
    private const val MAX_SSE_RETRY_DELAY_MS = 30_000L
    private const val MAX_SSE_POLL_RETRIES = 3
    private const val BASE_BACKOFF_MS = 1_000L
    private const val MAX_BACKOFF_MS = 60_000L
    private const val JITTER_MS = 1_000L
    private const val FALLBACK_INITIAL_DELAY_SECONDS = 60L
    private const val SSE_INVALID_REQUEST_BACKOFF_MS = 900_000L
    private const val AUTH_RETRY_DELAY_SECONDS = 900L
    private const val STOP_AWAIT_TIMEOUT_MS = 2_000L

    private val lifecycleLock = Any()
    private val running = AtomicBoolean(false)
    private val shouldRun = AtomicBoolean(false)
    private val startPending = AtomicBoolean(false)
    private val pendingStop = AtomicBoolean(false)
    private val activeInstance = AtomicReference<T3BgSyncService?>(null)

    fun isRunning(): Boolean = running.get()

    fun requestWakeAndReconnect(reason: String = "watchdog"): Boolean {
      val instance = activeInstance.get() ?: return false
      if (instance.stopped.get() || !running.get()) return false
      val wakeLock = T3BgWatchdogReceiver.acquireBoundedWakeLock(instance)
      val scheduled = instance.wakeAndReconnect(
        forcePoll = true,
        immediate = true,
        wakeLock = wakeLock,
      )
      if (!scheduled) {
        T3BgWatchdogReceiver.releaseWakeLock(wakeLock)
      }
      return true
    }

    fun startIfAllowed(context: Context): Boolean {
      val config = T3BgConfigStore.readConfig(context)
      if (
        !config.preferences.enabled ||
        !config.preferences.hasAnyCategoryEnabled() ||
        config.baseUrl.isNullOrBlank() ||
        T3BgConfigStore.isAuthPausedActive(context) ||
        !T3BgNotificationHelper.hasNotificationPermission(context)
      ) {
        stop(context)
        return false
      }
      val intent = synchronized(lifecycleLock) {
        T3BgConfigStore.setIntendedRunning(context, true)
        pendingStop.set(false)
        shouldRun.set(true)
        // Schedule periodic 15m WorkManager fallback and Doze-safe AlarmManager watchdog up front.
        T3BgRestartWorker.schedulePeriodicFallback(context)
        T3BgWatchdogReceiver.scheduleWatchdog(context)
        val actionName = if (running.get()) ACTION_REFRESH_CONFIG else ACTION_START
        if (!running.get()) {
          startPending.set(true)
        }
        Intent(context, T3BgSyncService::class.java).apply {
          action = actionName
        }
      }
      return try {
        ContextCompat.startForegroundService(context, intent)
        true
      } catch (_: Exception) {
        synchronized(lifecycleLock) {
          startPending.set(false)
        }
        if (T3BgConfigStore.isIntendedRunning(context)) {
          T3BgRestartWorker.schedulePeriodicFallback(context)
          T3BgRestartWorker.scheduleFallbackPoll(context, FALLBACK_INITIAL_DELAY_SECONDS)
        }
        false
      }
    }

    fun stop(context: Context) {
      T3BgConfigStore.setIntendedRunning(context, false)
      T3BgRestartWorker.cancelFallbackPolling(context)
      T3BgWatchdogReceiver.cancelWatchdog(context)
      val shouldCallStopService = synchronized(lifecycleLock) {
        shouldRun.set(false)
        pendingStop.set(true)
        !startPending.get()
      }
      activeInstance.get()?.requestStopAndAwait(STOP_AWAIT_TIMEOUT_MS)
      if (!shouldCallStopService) {
        // startForegroundService was called and onStartCommand has not run yet.
        // onStartCommand will call startForeground(...), see pendingStop, and stop cleanly.
        return
      }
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
