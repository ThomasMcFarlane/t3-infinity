package expo.modules.t3bgnotifications

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Shared notification channel definitions, ongoing foreground-service status notification,
 * and canonical alert posting helper aligned with `notifications.ts`.
 */
object T3BgNotificationHelper {
  const val CHANNEL_BG_SYNC = "t3_bg_sync"
  const val CHANNEL_APPROVALS = "infinity-approvals"
  const val CHANNEL_QUESTIONS = "infinity-questions"
  const val CHANNEL_ALERTS = "infinity-alerts"
  const val CHANNEL_PROMPTS = "infinity-prompts"

  const val FOREGROUND_NOTIFICATION_ID = 0x5433_4247
  const val ACTION_INFINITY_NOTIFICATION_TAP = "expo.modules.t3bgnotifications.ACTION_NOTIFICATION_TAP"
  const val EXTRA_FROM_BG_NOTIFICATION = "t3_from_bg_notification"
  private const val APP_SCHEME = "t3infinity"
  private val SAFE_DEEP_LINK_REGEX = Regex("^/threads/[^/]+/[^/]+$")

  fun hasNotificationPermission(context: Context): Boolean {
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      return false
    }
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS
      ) == PackageManager.PERMISSION_GRANTED
    } else {
      true
    }
  }

  fun ensureChannels(context: Context, locale: String = "en-GB") {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    val isThai = T3BgConfigStore.normalizeLocale(locale) == "th"

    val bgSyncChannel = NotificationChannel(
      CHANNEL_BG_SYNC,
      if (isThai) "การซิงค์พื้นหลัง" else "Background sync",
      NotificationManager.IMPORTANCE_MIN
    ).apply {
      description = if (isThai) {
        "ช่วยให้การแจ้งเตือนจาก Momento ทำงานได้ในพื้นหลัง"
      } else {
        "Keeps Momento notifications active while T3 Infinity is in the background."
      }
      setShowBadge(false)
      enableVibration(false)
      enableLights(false)
      setSound(null, null)
      lockscreenVisibility = Notification.VISIBILITY_SECRET
    }

    val approvalsChannel = NotificationChannel(
      CHANNEL_APPROVALS,
      if (isThai) "การอนุมัติ" else "Approvals",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {
      description = if (isThai) {
        "คำขอข้อมูลลับ การขยายพอด และการอนุมัติสิทธิ์"
      } else {
        "Secret requests, pod raises, and permission approvals."
      }
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      vibrationPattern = longArrayOf(0, 250, 150, 250)
      lightColor = Color.parseColor("#F59E0B")
      enableVibration(true)
    }

    val questionsChannel = NotificationChannel(
      CHANNEL_QUESTIONS,
      if (isThai) "คำถาม" else "Questions",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {
      description = if (isThai) {
        "คำถามและการตัดสินใจจากเอเจนต์ที่รอคำตอบของคุณ"
      } else {
        "Agent questions and decisions waiting for your reply."
      }
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      vibrationPattern = longArrayOf(0, 200, 120, 200)
      lightColor = Color.parseColor("#3B82F6")
      enableVibration(true)
    }

    val alertsChannel = NotificationChannel(
      CHANNEL_ALERTS,
      if (isThai) "การแจ้งเตือนระบบ" else "Alerts",
      NotificationManager.IMPORTANCE_DEFAULT
    ).apply {
      description = if (isThai) {
        "ปัญหาการซิงค์ ข้อผิดพลาด และคำเตือนของระบบ"
      } else {
        "Sync issues, failures, and system warnings."
      }
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      vibrationPattern = longArrayOf(0, 180)
      lightColor = Color.parseColor("#EF4444")
      enableVibration(true)
    }

    val promptsChannel = NotificationChannel(
      CHANNEL_PROMPTS,
      if (isThai) "เทิร์น" else "Turns",
      NotificationManager.IMPORTANCE_DEFAULT
    ).apply {
      description = if (isThai) {
        "รอบการทำงานของเอเจนต์ที่เสร็จสิ้นและการอัปเดตเธรด"
      } else {
        "Finished agent turns and thread updates."
      }
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      vibrationPattern = longArrayOf(0, 120)
      lightColor = Color.parseColor("#6366F1")
      enableVibration(true)
    }

    manager.createNotificationChannels(
      listOf(bgSyncChannel, approvalsChannel, questionsChannel, alertsChannel, promptsChannel)
    )
  }

  fun channelIdForCategory(category: String): String {
    return when (category) {
      "approvals" -> CHANNEL_APPROVALS
      "questions" -> CHANNEL_QUESTIONS
      "alerts" -> CHANNEL_ALERTS
      "prompts" -> CHANNEL_PROMPTS
      else -> CHANNEL_ALERTS
    }
  }

  fun buildForegroundNotification(context: Context, locale: String): Notification {
    ensureChannels(context, locale)
    val isThai = T3BgConfigStore.normalizeLocale(locale) == "th"
    val title = if (isThai) "T3 Infinity" else "T3 Infinity"
    val text = if (isThai) {
      "กำลังรับการแจ้งเตือนในพื้นหลัง"
    } else {
      "Listening for notifications in background"
    }
    val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val pendingIntent = if (launchIntent != null) {
      PendingIntent.getActivity(
        context,
        FOREGROUND_NOTIFICATION_ID,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    } else {
      null
    }

    return NotificationCompat.Builder(context, CHANNEL_BG_SYNC)
      .setSmallIcon(resolveSmallIconRes(context))
      .setContentTitle(title)
      .setContentText(text)
      .setOngoing(true)
      .setSilent(true)
      .setShowWhen(false)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setVisibility(NotificationCompat.VISIBILITY_SECRET)
      .setContentIntent(pendingIntent)
      .build()
  }

  /**
   * Post an item notification if permission is granted, category is allowed, and canonical ID
   * has not been seen yet. Records the canonical ID even when muted so re-enabling later
   * never replays historical items.
   */
  fun postIfNew(
    context: Context,
    canonicalId: String,
    category: String,
    title: String,
    body: String,
    deepLink: String? = null,
    questionId: String? = null,
    approvalId: String? = null,
    environmentId: String? = null,
    threadId: String? = null,
    tab: String? = null,
    itemKind: String? = null,
    sourceThreadId: String? = null,
    config: BgConfigSnapshot = T3BgConfigStore.readConfig(context),
  ): Boolean {
    if (!T3BgConfigStore.recordSeenIfNew(context, canonicalId)) {
      return false
    }
    if (!config.preferences.allowsCategory(category)) {
      return false
    }
    if (!hasNotificationPermission(context)) {
      return false
    }

    ensureChannels(context, config.locale)
    val channelId = channelIdForCategory(category)
    val resolvedTab = when (tab?.trim()?.lowercase()) {
      "approvals", "approval" -> "approvals"
      "questions", "question", "input" -> "questions"
      else -> if (category == "approvals") "approvals" else "questions"
    }
    val resolvedItemKind = when (itemKind?.trim()?.lowercase()) {
      "approval" -> "approval"
      "sign_off", "sign-off", "ready_for_test" -> "sign_off"
      "question" -> "question"
      else -> if (resolvedTab == "approvals") "approval" else "question"
    }
    val resolvedSourceThreadId = sourceThreadId?.takeIf { it.isNotBlank() } ?: threadId?.takeIf { it.isNotBlank() }
    val launchIntent = buildTapIntent(
      context = context,
      canonicalId = canonicalId,
      category = category,
      deepLink = deepLink,
      questionId = questionId,
      approvalId = approvalId,
      environmentId = environmentId,
      threadId = threadId,
      tab = resolvedTab,
      itemKind = resolvedItemKind,
      sourceThreadId = resolvedSourceThreadId,
    )
    val requestCode = canonicalId.hashCode()
    val pendingIntent = if (launchIntent != null) {
      PendingIntent.getActivity(
        context,
        requestCode,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    } else {
      null
    }

    val priority = when (category) {
      "approvals", "questions" -> NotificationCompat.PRIORITY_HIGH
      else -> NotificationCompat.PRIORITY_DEFAULT
    }

    val notification = NotificationCompat.Builder(context, channelId)
      .setSmallIcon(resolveSmallIconRes(context))
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setAutoCancel(true)
      .setPriority(priority)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setContentIntent(pendingIntent)
      .build()

    return try {
      NotificationManagerCompat.from(context).notify(canonicalId, requestCode, notification)
      true
    } catch (_: SecurityException) {
      false
    }
  }

  private fun buildTapIntent(
    context: Context,
    canonicalId: String,
    category: String,
    deepLink: String?,
    questionId: String?,
    approvalId: String?,
    environmentId: String?,
    threadId: String?,
    tab: String,
    itemKind: String,
    sourceThreadId: String?,
  ): Intent? {
    val cleanDeepLink = deepLink?.trim()?.takeIf { isSafeThreadDeepLink(it) }
    val intent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    intent.action = ACTION_INFINITY_NOTIFICATION_TAP
    intent.data = null
    intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    intent.putExtra(EXTRA_FROM_BG_NOTIFICATION, true)
    intent.putExtra("canonicalId", canonicalId)
    intent.putExtra("category", category)
    intent.putExtra("tab", tab)
    intent.putExtra("itemKind", itemKind)
    if (cleanDeepLink != null) intent.putExtra("deepLink", cleanDeepLink)
    if (!questionId.isNullOrBlank()) intent.putExtra("questionId", questionId)
    if (!approvalId.isNullOrBlank()) intent.putExtra("approvalId", approvalId)
    if (!environmentId.isNullOrBlank()) intent.putExtra("environmentId", environmentId)
    if (!threadId.isNullOrBlank()) intent.putExtra("threadId", threadId)
    if (!sourceThreadId.isNullOrBlank()) intent.putExtra("sourceThreadId", sourceThreadId)
    return intent
  }

  private fun isSafeThreadDeepLink(value: String): Boolean {
    if (!SAFE_DEEP_LINK_REGEX.matches(value)) return false
    val parts = value.split("/")
    if (parts.size != 4) return false
    val envSeg = parts[2]
    val threadSeg = parts[3]
    if (envSeg == "." || envSeg == ".." || threadSeg == "." || threadSeg == "..") return false
    return true
  }

  private fun resolveSmallIconRes(context: Context): Int {
    val appIcon = context.applicationInfo.icon
    return if (appIcon != 0) appIcon else android.R.drawable.ic_dialog_info
  }
}
