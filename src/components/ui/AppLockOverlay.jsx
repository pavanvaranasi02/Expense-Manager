import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Theme } from '../../theme/theme';

const AppLockOverlayContent = ({ label, onUnlock }) => {
  const [unlocking, setUnlocking] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const triggerUnlock = async () => {
    if (unlocking) return;
    setUnlocking(true);
    setErrorMsg('');
    try {
      const ok = await onUnlock?.();
      if (!ok) {
        setErrorMsg('Authentication cancelled or failed. Tap below to try again.');
      }
    } finally {
      setUnlocking(false);
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      const ok = await onUnlock?.();
      if (active && !ok) {
        setErrorMsg('Authentication cancelled or failed. Tap below to try again.');
      }
    })();
    return () => {
      active = false;
    };
  }, [onUnlock]);

  return (
    <Modal visible animationType="fade" statusBarTranslucent>
      <View style={styles.container}>
        <View style={styles.iconCircle}>
          <Ionicons name="lock-closed" size={34} color={Theme.colors.primary} />
        </View>
        <Text style={styles.title}>KOSH is Locked</Text>
        <Text style={styles.subtitle}>
          Verify with {label} or your device passcode to continue.
        </Text>

        {!!errorMsg && <Text style={styles.errorText}>{errorMsg}</Text>}

        <TouchableOpacity
          style={styles.unlockBtn}
          onPress={triggerUnlock}
          disabled={unlocking}
          activeOpacity={0.85}
        >
          {unlocking ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <>
              <Ionicons name="finger-print" size={20} color="#FFFFFF" />
              <Text style={styles.unlockBtnText}>Unlock KOSH</Text>
            </>
          )}
        </TouchableOpacity>
      </View>
    </Modal>
  );
};

const AppLockOverlay = ({ visible, label = 'Face ID / Fingerprint', onUnlock }) => {
  if (!visible) return null;
  return <AppLockOverlayContent label={label} onUnlock={onUnlock} />;
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Theme.colors.background,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 32,
  },
  iconCircle: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: Theme.colors.primaryLight,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 20,
  },
  title: {
    fontSize: 22,
    fontFamily: Theme.typography.fontFamily.bold,
    color: Theme.colors.text,
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    fontFamily: Theme.typography.fontFamily.medium,
    color: Theme.colors.textMuted,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 24,
  },
  errorText: {
    fontSize: 12,
    fontFamily: Theme.typography.fontFamily.medium,
    color: Theme.colors.error,
    textAlign: 'center',
    marginBottom: 16,
  },
  unlockBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Theme.colors.primary,
    paddingVertical: 14,
    paddingHorizontal: 28,
    borderRadius: Theme.radius.lg,
    minWidth: 190,
  },
  unlockBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontFamily: Theme.typography.fontFamily.semiBold,
  },
});

export default AppLockOverlay;
