package com.pavan.kosh.autotrack

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony

/**
 * Receives incoming SMS broadcasts when RECEIVE_SMS is granted, persists them to KoshNotificationStore,
 * and emits a live event to React Native if the JS runtime is active.
 */
class KoshSmsReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context?, intent: Intent?) {
    if (context == null || intent == null) return
    if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return

    val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
    if (messages.isNullOrEmpty()) return

    val groupedBySender = LinkedHashMap<String, StringBuilder>()
    var latestTs = System.currentTimeMillis()

    for (msg in messages) {
      val sender = msg.displayOriginatingAddress ?: msg.originatingAddress ?: ""
      val body = msg.messageBody ?: ""
      if (msg.timestampMillis > 0L) {
        latestTs = msg.timestampMillis
      }
      val sb = groupedBySender.getOrPut(sender) { StringBuilder() }
      sb.append(body)
    }

    for ((sender, bodyBuilder) in groupedBySender) {
      val body = bodyBuilder.toString().trim()
      if (body.isEmpty()) continue
      val id = "sms_rx_${sender}_${latestTs}"

      KoshNotificationStore.append(
        context = context.applicationContext,
        id = id,
        packageName = "sms",
        title = sender,
        body = body,
        sender = sender,
        timestampMs = latestTs,
        source = "sms"
      )

      KoshAutoTrackModule.emitIncomingMessage(
        id = id,
        packageName = "sms",
        title = sender,
        body = body,
        sender = sender,
        timestampMs = latestTs,
        source = "sms"
      )
    }
  }
}
