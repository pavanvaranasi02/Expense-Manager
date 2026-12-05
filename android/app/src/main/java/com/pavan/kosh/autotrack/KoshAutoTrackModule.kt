package com.pavan.kosh.autotrack

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.lang.ref.WeakReference

/**
 * React Native bridge exposed as NativeModules.KoshNotificationListener.
 * Handles permission status checks, Android settings intents, stored notification history,
 * and live event emission to JS.
 */
class KoshAutoTrackModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  companion object {
    const val MODULE_NAME = "KoshNotificationListener"
    const val EVENT_NAME = "KoshAutoTrackNotification"

    @Volatile
    private var activeInstance: WeakReference<KoshAutoTrackModule>? = null

    fun emitIncomingMessage(
      id: String,
      packageName: String,
      title: String,
      body: String,
      sender: String,
      timestampMs: Long,
      source: String
    ) {
      val module = activeInstance?.get() ?: return
      val ctx = module.reactContext
      if (!ctx.hasActiveReactInstance()) return

      val params: WritableMap = Arguments.createMap().apply {
        putString("id", id)
        putString("packageName", packageName)
        putString("title", title)
        putString("body", body)
        putString("sender", sender)
        putDouble("timestamp", timestampMs.toDouble())
        putString("source", source)
      }

      try {
        ctx
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit(EVENT_NAME, params)
      } catch (_: Exception) {
        // Ignore if JS catalyst instance is tearing down
      }
    }
  }

  init {
    activeInstance = WeakReference(this)
  }

  override fun getName(): String = MODULE_NAME

  override fun invalidate() {
    if (activeInstance?.get() === this) {
      activeInstance = null
    }
    super.invalidate()
  }

  @ReactMethod
  fun startListening(promise: Promise) {
    activeInstance = WeakReference(this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      try {
        android.service.notification.NotificationListenerService.requestRebind(
          ComponentName(reactContext, KoshNotificationListenerService::class.java)
        )
      } catch (_: Exception) {
        // Safe to ignore if notification access is not yet granted
      }
    }
    promise.resolve(isNotificationAccessEnabled())
  }

  @ReactMethod
  fun stopListening(promise: Promise) {
    promise.resolve(true)
  }

  @ReactMethod
  fun isNotificationAccessGranted(promise: Promise) {
    promise.resolve(isNotificationAccessEnabled())
  }

  @ReactMethod
  fun isBatteryOptimizationIgnored(promise: Promise) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val pm = reactContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val ignoring = pm?.isIgnoringBatteryOptimizations(reactContext.packageName) ?: false
        promise.resolve(ignoring)
      } else {
        promise.resolve(true)
      }
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun openNotificationAccessSettings(promise: Promise) {
    try {
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactContext.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun openBatteryOptimizationSettings(promise: Promise) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val pm = reactContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val alreadyIgnoring = pm?.isIgnoringBatteryOptimizations(reactContext.packageName) ?: false
        if (!alreadyIgnoring) {
          val directIntent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:${reactContext.packageName}")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          reactContext.startActivity(directIntent)
          promise.resolve(true)
          return
        }
      }
      val fallbackIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactContext.startActivity(fallbackIntent)
      promise.resolve(true)
    } catch (_: Exception) {
      try {
        val appIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.parse("package:${reactContext.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactContext.startActivity(appIntent)
        promise.resolve(true)
      } catch (_: Exception) {
        promise.resolve(false)
      }
    }
  }

  @ReactMethod
  fun getNotificationsInRange(startMs: Double, endMs: Double, promise: Promise) {
    try {
      val items = KoshNotificationStore.getInRange(
        context = reactContext,
        startMs = startMs.toLong(),
        endMs = endMs.toLong()
      )
      val arr = Arguments.createArray()
      for (obj in items) {
        val map = Arguments.createMap().apply {
          putString("id", obj.optString("id"))
          putString("packageName", obj.optString("packageName"))
          putString("title", obj.optString("title"))
          putString("body", obj.optString("body"))
          putString("sender", obj.optString("sender"))
          putDouble("timestamp", obj.optLong("timestamp").toDouble())
          putString("source", obj.optString("source"))
        }
        arr.pushMap(map)
      }
      promise.resolve(arr)
    } catch (e: Exception) {
      promise.reject("AUTO_TRACK_READ_ERROR", e.message, e)
    }
  }

  private fun isNotificationAccessEnabled(): Boolean {
    return try {
      val flat = Settings.Secure.getString(
        reactContext.contentResolver,
        "enabled_notification_listeners"
      ) ?: return false
      val component = ComponentName(reactContext, KoshNotificationListenerService::class.java)
      flat.contains(component.flattenToString()) || flat.contains(reactContext.packageName)
    } catch (_: Exception) {
      false
    }
  }
}
