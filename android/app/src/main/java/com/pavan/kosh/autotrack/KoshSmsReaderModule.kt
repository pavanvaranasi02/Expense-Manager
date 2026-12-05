package com.pavan.kosh.autotrack

import android.Manifest
import android.content.pm.PackageManager
import android.provider.Telephony
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Callback
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import org.json.JSONArray
import org.json.JSONObject

/**
 * React Native bridge exposed as NativeModules.KoshSmsReader.
 * Queries Android's SMS Inbox within a requested [minDate, maxDate] window when READ_SMS is granted.
 */
class KoshSmsReaderModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "KoshSmsReader"

  @ReactMethod
  fun list(filterJson: String, onError: Callback, onSuccess: Callback) {
    try {
      val granted = ContextCompat.checkSelfPermission(
        reactContext,
        Manifest.permission.READ_SMS
      ) == PackageManager.PERMISSION_GRANTED

      if (!granted) {
        onSuccess.invoke(0, "[]")
        return
      }

      val filter = try {
        JSONObject(filterJson)
      } catch (_: Exception) {
        JSONObject()
      }

      val minDate = filter.optLong("minDate", 0L)
      val maxDate = filter.optLong("maxDate", System.currentTimeMillis())
      val maxCount = filter.optInt("maxCount", 500).coerceIn(1, 2000)

      val selection = "${Telephony.Sms.DATE} >= ? AND ${Telephony.Sms.DATE} <= ?"
      val selectionArgs = arrayOf(minDate.toString(), maxDate.toString())
      val sortOrder = "${Telephony.Sms.DATE} ASC"

      val results = JSONArray()
      val cursor = reactContext.contentResolver.query(
        Telephony.Sms.Inbox.CONTENT_URI,
        arrayOf(
          Telephony.Sms._ID,
          Telephony.Sms.ADDRESS,
          Telephony.Sms.BODY,
          Telephony.Sms.DATE
        ),
        selection,
        selectionArgs,
        sortOrder
      )

      cursor?.use { c ->
        val idIdx = c.getColumnIndex(Telephony.Sms._ID)
        val addrIdx = c.getColumnIndex(Telephony.Sms.ADDRESS)
        val bodyIdx = c.getColumnIndex(Telephony.Sms.BODY)
        val dateIdx = c.getColumnIndex(Telephony.Sms.DATE)

        while (c.moveToNext() && results.length() < maxCount) {
          val obj = JSONObject().apply {
            put("_id", if (idIdx >= 0) c.getString(idIdx) else "")
            put("address", if (addrIdx >= 0) c.getString(addrIdx) ?: "" else "")
            put("body", if (bodyIdx >= 0) c.getString(bodyIdx) ?: "" else "")
            put("date", if (dateIdx >= 0) c.getLong(dateIdx) else 0L)
          }
          results.put(obj)
        }
      }

      onSuccess.invoke(results.length(), results.toString())
    } catch (e: Exception) {
      onError.invoke(e.message ?: "Failed to read SMS inbox")
    }
  }
}
