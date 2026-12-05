# Android Auto Expense & Credit Native Bridge

This document describes the native Android Kotlin modules and manifest registrations required by [autoTransactionService.js](./autoTransactionService.js).

> **Note on `.gitignore`:** `/android` is gitignored in this repository, so the `.kt` files in `android/app/src/main/java/com/pavan/kosh/autotrack/` are explicitly force-tracked in Git (`git add -f`). If you run `expo prebuild --clean`, re-apply the `AndroidManifest.xml` and `MainApplication.kt` registrations below.

## Native Files (`android/app/src/main/java/com/pavan/kosh/autotrack/`)

1. **`KoshNotificationStore.kt`**
   - Thread-safe `SharedPreferences` (`kosh_auto_track_store`) ring buffer storing up to 1,000 captured notifications/SMS (30-day retention).
   - Survives app/process termination so `syncMissedMessagesOnResume()` can recover missed transactions when KOSH reopens.

2. **`KoshNotificationListenerService.kt`**
   - Extends Android `NotificationListenerService`.
   - Ignores ongoing/group-summary notifications and KOSH's own package, persists incoming bank/UPI/card notifications to `KoshNotificationStore`, and emits live `KoshAutoTrackNotification` events to JS when active.

3. **`KoshSmsReceiver.kt`**
   - `BroadcastReceiver` for `android.provider.Telephony.SMS_RECEIVED`.
   - Concatenates multi-part SMS, persists to `KoshNotificationStore`, and emits `KoshAutoTrackNotification` to JS.

4. **`KoshAutoTrackModule.kt`**
   - Exposed to JS as `NativeModules.KoshNotificationListener`.
   - Methods: `startListening()`, `stopListening()`, `isNotificationAccessGranted()`, `isBatteryOptimizationIgnored()`, `openNotificationAccessSettings()`, `openBatteryOptimizationSettings()`, `getNotificationsInRange(startMs, endMs)`.

5. **`KoshSmsReaderModule.kt`**
   - Exposed to JS as `NativeModules.KoshSmsReader`.
   - Method: `list(filterJson, onError, onSuccess)` — queries `Telephony.Sms.Inbox.CONTENT_URI` within `[minDate, maxDate]` when `READ_SMS` permission is granted (used by Past Date Range Sync).

6. **`KoshAutoTrackPackage.kt`**
   - Registers `KoshAutoTrackModule` and `KoshSmsReaderModule` with React Native.

## Required Native Registrations

### 1. `android/app/src/main/java/com/pavan/kosh/MainApplication.kt`
```kotlin
import com.pavan.kosh.autotrack.KoshAutoTrackPackage
// inside PackageList(this).packages.apply { ... }
add(KoshAutoTrackPackage())
```

### 2. `android/app/src/main/AndroidManifest.xml`
Permissions:
```xml
<uses-permission android:name="android.permission.READ_SMS"/>
<uses-permission android:name="android.permission.RECEIVE_SMS"/>
<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"/>
```
Inside `<application>`:
```xml
<service
  android:name=".autotrack.KoshNotificationListenerService"
  android:label="KOSH Auto Expense Tracker"
  android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"
  android:exported="true">
  <intent-filter>
    <action android:name="android.service.notification.NotificationListenerService"/>
  </intent-filter>
</service>
<receiver
  android:name=".autotrack.KoshSmsReceiver"
  android:permission="android.permission.BROADCAST_SMS"
  android:exported="true">
  <intent-filter android:priority="999">
    <action android:name="android.provider.Telephony.SMS_RECEIVED"/>
  </intent-filter>
</receiver>
```
