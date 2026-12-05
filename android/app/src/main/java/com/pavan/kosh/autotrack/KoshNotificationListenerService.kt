package com.pavan.kosh.autotrack

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Listens to incoming Android notifications (bank apps, UPI apps, SMS apps) even when KOSH is closed.
 * Persists notifications to KoshNotificationStore and forwards live events to React Native if active.
 */
class KoshNotificationListenerService : NotificationListenerService() {

  companion object {
    private val IGNORED_PACKAGES = setOf(
      "com.pavan.kosh",
      "android",
      "com.android.systemui",
      "com.android.vending"
    )
  }

  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null) return
    val pkg = sbn.packageName ?: return
    if (IGNORED_PACKAGES.contains(pkg)) return

    val notification = sbn.notification ?: return
    val flags = notification.flags
    if ((flags and Notification.FLAG_ONGOING_EVENT) != 0) return
    if ((flags and Notification.FLAG_GROUP_SUMMARY) != 0) return

    val extras = notification.extras ?: return
    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
    val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim().orEmpty()
    val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
    val body = if (bigText.isNotEmpty()) bigText else text

    if (title.isEmpty() && body.isEmpty()) return

    val timestampMs = if (sbn.postTime > 0L) sbn.postTime else System.currentTimeMillis()
    val notifId = "notif_${sbn.key}_${timestampMs}"

    KoshNotificationStore.append(
      context = applicationContext,
      id = notifId,
      packageName = pkg,
      title = title,
      body = body,
      sender = title,
      timestampMs = timestampMs,
      source = "notification"
    )

    KoshAutoTrackModule.emitIncomingMessage(
      id = notifId,
      packageName = pkg,
      title = title,
      body = body,
      sender = title,
      timestampMs = timestampMs,
      source = "notification"
    )
  }
}
