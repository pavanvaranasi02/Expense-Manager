import AsyncStorage from '@react-native-async-storage/async-storage';
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

const APP_LOCK_ENABLED_KEY = 'kosh_app_lock_enabled_v1';

export const getAppLockEnabled = async () => {
  try {
    const val = await AsyncStorage.getItem(APP_LOCK_ENABLED_KEY);
    return val === 'true';
  } catch {
    return false;
  }
};

export const setAppLockEnabled = async (enabled) => {
  try {
    await AsyncStorage.setItem(APP_LOCK_ENABLED_KEY, enabled ? 'true' : 'false');
    return true;
  } catch {
    return false;
  }
};

export const getBiometricCapability = async () => {
  try {
    const [hasHardware, isEnrolled, types] = await Promise.all([
      LocalAuthentication.hasHardwareAsync(),
      LocalAuthentication.isEnrolledAsync(),
      LocalAuthentication.supportedAuthenticationTypesAsync(),
    ]);

    const authType = LocalAuthentication.AuthenticationType;
    const hasFace = types.includes(authType.FACIAL_RECOGNITION);
    const hasFingerprint = types.includes(authType.FINGERPRINT);
    const hasIris = types.includes(authType.IRIS);

    let label = 'Device Passcode';
    if (hasFace && hasFingerprint) {
      label = 'Biometrics / Passcode';
    } else if (hasFace) {
      label = Platform.OS === 'ios' ? 'Face ID' : 'Face Unlock';
    } else if (hasFingerprint) {
      label = Platform.OS === 'ios' ? 'Touch ID' : 'Fingerprint';
    } else if (hasIris) {
      label = 'Iris Unlock';
    }

    return {
      hasHardware,
      isEnrolled,
      hasFace,
      hasFingerprint,
      label,
      canUseBiometrics: hasHardware && isEnrolled,
    };
  } catch {
    return {
      hasHardware: false,
      isEnrolled: false,
      hasFace: false,
      hasFingerprint: false,
      label: 'Device Passcode',
      canUseBiometrics: false,
    };
  }
};

export const authenticateWithBiometrics = async (promptMessage = 'Unlock KOSH') => {
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      fallbackLabel: 'Use Passcode',
      cancelLabel: 'Cancel',
      disableDeviceFallback: false,
    });
    return {
      success: Boolean(result?.success),
      error: result?.error || null,
    };
  } catch (error) {
    return {
      success: false,
      error: error?.message || 'Authentication failed',
    };
  }
};
