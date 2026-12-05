import {
  Manrope_400Regular,
  Manrope_500Medium,
  Manrope_600SemiBold,
  Manrope_700Bold,
} from '@expo-google-fonts/manrope';
import { registerRootComponent } from 'expo';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import 'react-native-url-polyfill/auto';
import { AppAlertHost } from './src/components/ui/AppAlert';
import AppLockOverlay from './src/components/ui/AppLockOverlay';
import OfflineBanner from './src/components/OfflineBanner';
import UpdateModal from './src/components/UpdateModal';
import useNetworkSync from './src/hooks/useNetworkSync';
import AppNavigator from './src/navigation/AppNavigator';
import { initStateLoggers } from './src/services/activityLogService';
import {
  authenticateWithBiometrics,
  getAppLockEnabled,
  getBiometricCapability,
} from './src/services/appLockService';
import { initErrorLogger } from './src/services/errorLogService';
import {
  startContinuousBackgroundListener,
  syncMissedMessagesOnResume,
} from './src/services/autoTransactionService';
import { checkForGitHubUpdates } from './src/services/updateService';
import { refreshWidgetSnapshot } from './src/services/widgetService';

if (Platform.OS === 'android') {
  try {
    const { registerWidgetTaskHandler } = require('react-native-android-widget');
    const { default: androidWidgetTaskHandler } = require('./src/widgets/androidWidgetTaskHandler');
    registerWidgetTaskHandler(androidWidgetTaskHandler);
  } catch (e) {
    console.log('⚠️ Widget task handler registration skipped:', e?.message || e);
  }
}

SplashScreen.preventAutoHideAsync().catch(() => {});

const SyncProvider = ({ children }) => {
  useNetworkSync();
  return children;
};

function App() {
  const [fontsLoaded, fontError] = useFonts({
    Manrope_400Regular,
    Manrope_500Medium,
    Manrope_600SemiBold,
    Manrope_700Bold,
  });
  const [updateInfo, setUpdateInfo] = useState(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [isAppLocked, setIsAppLocked] = useState(false);
  const [biometricLabel, setBiometricLabel] = useState('Face ID / Fingerprint');

  useEffect(() => {
    initErrorLogger();
    const stopLoggers = initStateLoggers();

    let mounted = true;
    let wasBackgrounded = false;

    (async () => {
      const [lockEnabled, cap] = await Promise.all([
        getAppLockEnabled(),
        getBiometricCapability(),
      ]);
      if (mounted) {
        if (cap?.label) setBiometricLabel(cap.label);
        if (lockEnabled) setIsAppLocked(true);
      }

      const result = await checkForGitHubUpdates();
      if (mounted && result?.success && result?.hasUpdate) {
        setUpdateInfo(result);
        setShowUpdateModal(true);
      }
      // Recover any missed notifications/SMS since last checkpoint if background process was killed
      await syncMissedMessagesOnResume();
      await startContinuousBackgroundListener();
    })();

    const appStateSub = AppState.addEventListener('change', async (nextState) => {
      if (nextState === 'background') {
        wasBackgrounded = true;
        refreshWidgetSnapshot();
      } else if (nextState === 'inactive') {
        refreshWidgetSnapshot();
      } else if (nextState === 'active') {
        if (wasBackgrounded) {
          wasBackgrounded = false;
          const lockEnabled = await getAppLockEnabled();
          if (mounted && lockEnabled) {
            setIsAppLocked(true);
          }
        }
        syncMissedMessagesOnResume();
        startContinuousBackgroundListener();
      }
    });

    return () => {
      mounted = false;
      appStateSub?.remove();
      stopLoggers();
    };
  }, []);

  const handleUnlockApp = useCallback(async () => {
    const res = await authenticateWithBiometrics('Unlock KOSH');
    if (res.success) {
      setIsAppLocked(false);
      return true;
    }
    return false;
  }, []);

  const onLayoutRootView = useCallback(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) {
    return null;
  }

  return (
    <GestureHandlerRootView style={styles.root} onLayout={onLayoutRootView}>
      <SyncProvider>
        <View style={styles.root}>
          <SafeAreaProvider>
            <OfflineBanner />
            <StatusBar style="dark" />
            <AppNavigator />
            <AppAlertHost />
            <UpdateModal
              visible={showUpdateModal}
              updateInfo={updateInfo}
              onClose={() => setShowUpdateModal(false)}
            />
            <AppLockOverlay
              visible={isAppLocked}
              label={biometricLabel}
              onUnlock={handleUnlockApp}
            />
          </SafeAreaProvider>
        </View>
      </SyncProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});

registerRootComponent(App);
