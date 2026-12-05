package com.pavan.kosh.autotrack

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Thread-safe SharedPreferences-backed ring buffer for captured bank/UPI notifications and SMS.
 * Survives process death so missed messages are recovered on next app resume.
 */
object KoshNotificationStore {
  private const val PREFS_NAME = "kosh_auto_track_store"
  private const val KEY_MESSAGES = "captured_messages_v1"
  private const val MAX_STORED = 1000
  private const val MAX_AGE_MS = 30L * 24L * 60L * 60L * 1000L

  private val lock = Any()

  fun append(
    context: Context,
    id: String,
    packageName: String,
    title: String,
    body: String,
    sender: String,
    timestampMs: Long,
    source: String
  ) {
    val cleanBody = body.trim()
    val cleanTitle = title.trim()
    if (cleanBody.isEmpty() && cleanTitle.isEmpty()) return

    synchronized(lock) {
      val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      val existing = readArray(prefs.getString(KEY_MESSAGES, null))
      val now = System.currentTimeMillis()
      val cutoff = now - MAX_AGE_MS

      val minuteBucket = timestampMs / 60000L
      val dedupeSig = "${packageName.lowercase(Locale.ROOT)}|${cleanTitle.lowercase(Locale.ROOT)}|${cleanBody.lowercase(Locale.ROOT)}|$minuteBucket"

      val kept = ArrayList<JSONObject>(existing.length() + 1)
      var alreadyPresent = false

      for (i in 0 until existing.length()) {
        val obj = existing.optJSONObject(i) ?: continue
        val ts = obj.optLong("timestamp", 0L)
        if (ts < cutoff) continue
        if (obj.optString("id") == id || obj.optString("_sig") == dedupeSig) {
          alreadyPresent = true
        }
        kept.add(obj)
      }

      if (!alreadyPresent) {
        val item = JSONObject().apply {
          put("id", id)
          put("packageName", packageName)
          put("title", cleanTitle)
          put("body", cleanBody)
          put("sender", sender)
          put("timestamp", timestampMs)
          put("source", source)
          put("_sig", dedupeSig)
        }
        kept.add(item)
      }

      kept.sortBy { it.optLong("timestamp", 0L) }
      val trimmed = if (kept.size > MAX_STORED) {
        kept.subList(kept.size - MAX_STORED, kept.size)
      } else {
        kept
      }

      val out = JSONArray()
      for (item in trimmed) {
        out.put(item)
      }
      prefs.edit().putString(KEY_MESSAGES, out.toString()).apply()
    }
  }

  fun getInRange(context: Context, startMs: Long, endMs: Long): List<JSONObject> {
    synchronized(lock) {
      val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      val arr = readArray(prefs.getString(KEY_MESSAGES, null))
      val result = ArrayList<JSONObject>()
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        val ts = obj.optLong("timestamp", 0L)
        if (ts in startMs..endMs) {
          result.add(obj)
        }
      }
      result.sortBy { it.optLong("timestamp", 0L) }
      return result
    }
  }

  private fun readArray(raw: String?): JSONArray {
    if (raw.isNullOrBlank()) return JSONArray()
    return try {
      JSONArray(raw)
    } catch (_: Exception) {
      JSONArray()
    }
  }
}
