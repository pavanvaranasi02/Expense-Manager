import { Ionicons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppAlert as Alert } from '../../components/ui/AppAlert';
import ScreenHeader from '../../components/ui/ScreenHeader';
import { getAccounts } from '../../services/accountService';
import {
  clearAutoTransactionsInRange,
  DEFAULT_AUTO_TRACK_SETTINGS,
  getAutoTrackPermissionStatus,
  getAutoTrackSettings,
  openBackgroundOptimizationSettings,
  openNotificationAccessSettings,
  parseBulkMessageText,
  requestBackgroundAndNotificationPermissions,
  startContinuousBackgroundListener,
  stopContinuousBackgroundListener,
  syncMessagesInDateRange,
  syncMissedMessagesOnResume,
  updateAutoTrackSettings,
} from '../../services/autoTransactionService';
import useAuthStore from '../../store/useAuthStore';
import { Theme } from '../../theme/theme';

const ModernToggle = ({ value, onValueChange, activeColor = Theme.colors.primary }) => (
  <TouchableOpacity
    activeOpacity={0.8}
    onPress={() => onValueChange(!value)}
    style={[
      styles.toggleTrack,
      { backgroundColor: value ? activeColor : '#E5E7EB' },
    ]}
  >
    <View
      style={[
        styles.toggleThumb,
        value && styles.toggleThumbActive,
      ]}
    />
  </TouchableOpacity>
);

const AutoTrackSettingsScreen = ({ navigation }) => {
  const { userProfile, updateProfile } = useAuthStore();

  const [autoTrackSettings, setAutoTrackSettings] = useState({
    ...DEFAULT_AUTO_TRACK_SETTINGS,
    ...(userProfile?.autoTrackSettings || {}),
  });
  const [syncingAuto, setSyncingAuto] = useState(false);
  const [rangeStartDate, setRangeStartDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d;
  });
  const [rangeEndDate, setRangeEndDate] = useState(() => new Date());
  const [showStartPicker, setShowStartPicker] = useState(false);
  const [showEndPicker, setShowEndPicker] = useState(false);
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [accounts, setAccounts] = useState([]);
  const [permStatus, setPermStatus] = useState({
    supported: Platform.OS === 'android',
    notificationAccess: false,
    smsAccess: false,
    batteryOptimizationIgnored: false,
  });

  useEffect(() => {
    let active = true;
    const refreshStatus = async () => {
      const [loaded, perms, accRes] = await Promise.all([
        getAutoTrackSettings(),
        getAutoTrackPermissionStatus(),
        getAccounts(),
      ]);
      if (!active) return;
      if (loaded) setAutoTrackSettings(loaded);
      if (perms) setPermStatus(perms);
      if (accRes?.accounts) setAccounts(accRes.accounts);
    };

    refreshStatus();
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        refreshStatus();
      }
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  const persistAutoTrackPatch = async (patch) => {
    const merged = { ...autoTrackSettings, ...patch };
    setAutoTrackSettings(merged);
    const res = await updateAutoTrackSettings(patch);
    if (res?.settings) {
      setAutoTrackSettings(res.settings);
      updateProfile({ autoTrackSettings: res.settings });
    }
  };

  const handleAutoTrackMasterToggle = async (value) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (!value) {
      await stopContinuousBackgroundListener();
      await persistAutoTrackPatch({
        enabled: false,
        backgroundRunning: false,
      });
      return;
    }

    Alert.alert(
      'Enable Continuous Background Sync?',
      'To add expenses and credits directly from bank/UPI notifications in real time, KOSH needs:\n\n1. Continuous Background Running (disable battery optimization so Android does not kill the listener)\n2. Notification & SMS Access\n\nIf the background process is ever killed, KOSH will automatically sync missed messages from your last checkpoint when reopened—with strict duplicate protection.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Enable Only',
          onPress: async () => {
            await persistAutoTrackPatch({
              enabled: true,
              lastSyncedAtMs: autoTrackSettings.lastSyncedAtMs || Date.now(),
            });
            await startContinuousBackgroundListener();
          },
        },
        {
          text: 'Allow Background & Notifications',
          onPress: () => {
            (async () => {
              try {
                const perms = await requestBackgroundAndNotificationPermissions();
                await persistAutoTrackPatch({
                  enabled: true,
                  backgroundRunning: true,
                  notificationAccessGranted: perms.notificationPermission,
                  lastSyncedAtMs: autoTrackSettings.lastSyncedAtMs || Date.now(),
                });
                await startContinuousBackgroundListener();
              } catch (err) {
                console.log('⚠️ Auto-track enable warning:', err?.message || err);
              }
            })();

            setTimeout(async () => {
              try {
                if (Platform.OS === 'android') {
                  const status = await getAutoTrackPermissionStatus();
                  const opened = !status.notificationAccess
                    ? await openNotificationAccessSettings()
                    : await openBackgroundOptimizationSettings();
                  if (!opened) {
                    await Linking.openSettings();
                  }
                } else {
                  await Linking.openSettings();
                }
              } catch (err) {
                Alert.alert(
                  'Open Settings',
                  `Please open your device Settings for KOSH manually (${err?.message || 'unable to redirect'}).`
                );
              }
            }, 150);
          },
        },
      ]
    );
  };

  const handleSyncMissedNow = async () => {
    setSyncingAuto(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    try {
      const res = await syncMissedMessagesOnResume({ manual: true });
      const updated = await getAutoTrackSettings();
      setAutoTrackSettings(updated);
      if (res?.success) {
        Alert.alert(
          'Sync Complete',
          `Scanned ${res.scannedMessages || 0} message(s).\nAdded ${res.addedExpenses || 0} expense(s) and ${res.addedCredits || 0} credit(s).\nSkipped ${res.skippedDuplicates || 0} duplicate(s).`
        );
      } else {
        Alert.alert('Sync Failed', res?.error || 'Could not sync missed messages.');
      }
    } finally {
      setSyncingAuto(false);
    }
  };

  const handleSyncDateRange = async (extraMessages = null) => {
    if (rangeStartDate > rangeEndDate) {
      Alert.alert('Invalid Range', 'Start date must be on or before end date.');
      return;
    }
    setSyncingAuto(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const res = await syncMessagesInDateRange(rangeStartDate, rangeEndDate, {
        messages: extraMessages,
      });
      const [updated, perms] = await Promise.all([
        getAutoTrackSettings(),
        getAutoTrackPermissionStatus(),
      ]);
      setAutoTrackSettings(updated);
      setPermStatus(perms);

      if (res?.smsPermissionMissing) {
        Alert.alert(
          'SMS Permission Required',
          "To scan past SMS in a date range, allow SMS permission for KOSH (if greyed out, enable 'Allow restricted settings' in Android App Info first), or use Paste SMS.",
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Open App Settings', onPress: () => Linking.openSettings() },
          ]
        );
      } else if (res?.success) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        Alert.alert(
          'Past Range Synced',
          `Scanned ${res.scannedMessages || 0} message(s).\nAdded ${res.addedExpenses || 0} expense(s) and ${res.addedCredits || 0} credit(s).\nSkipped ${res.skippedDuplicates || 0} duplicate(s).`
        );
      } else {
        Alert.alert('Sync Failed', res?.error || 'Could not sync date range.');
      }
    } finally {
      setSyncingAuto(false);
    }
  };

  const handlePasteImport = async () => {
    const parsedMsgs = parseBulkMessageText(pasteText, rangeEndDate);
    if (parsedMsgs.length === 0) {
      Alert.alert('No Messages', 'Paste one or more bank/UPI SMS or notification messages.');
      return;
    }
    setShowPasteModal(false);
    setPasteText('');
    await handleSyncDateRange(parsedMsgs);
  };

  const handleClearAutoInRange = () => {
    if (rangeStartDate > rangeEndDate) {
      Alert.alert('Invalid Range', 'Start date must be on or before end date.');
      return;
    }
    Alert.alert(
      'Clear Auto-Tracked Transactions?',
      `This will delete all auto-tracked expenses and credits between ${rangeStartDate.toLocaleDateString('en-IN')} and ${rangeEndDate.toLocaleDateString('en-IN')} and reverse their account balance impact. Manual entries are not affected.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear Range',
          style: 'destructive',
          onPress: async () => {
            setSyncingAuto(true);
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            try {
              const res = await clearAutoTransactionsInRange(rangeStartDate, rangeEndDate);
              if (res?.success) {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                Alert.alert(
                  'Auto-Tracked Cleared',
                  `Removed ${res.deletedExpenses || 0} auto expense(s) and ${res.deletedCredits || 0} auto credit(s) and restored account balances.`
                );
              } else {
                Alert.alert('Clear Failed', res?.error || 'Could not clear auto-tracked transactions.');
              }
            } finally {
              setSyncingAuto(false);
            }
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <StatusBar barStyle="dark-content" />
      <ScreenHeader title="Auto Expense & Credit" showBack navigation={navigation} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        <View style={styles.card}>
          <View style={[styles.switchRow, autoTrackSettings.enabled && styles.borderBottom]}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.settingLabel}>Auto-Add Expenses & Credits</Text>
              <Text style={styles.settingSubLabel}>
                Directly log debits & credits from bank/UPI notifications
              </Text>
            </View>
            <ModernToggle
              value={autoTrackSettings.enabled}
              onValueChange={handleAutoTrackMasterToggle}
              activeColor={Theme.colors.primary}
            />
          </View>

          {autoTrackSettings.enabled && (
            <>
              <View style={[styles.switchRow, styles.borderBottom]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingLabel}>Auto-Add Expenses (Debits)</Text>
                  <Text style={styles.settingSubLabel}>Log spent, paid & debited alerts</Text>
                </View>
                <ModernToggle
                  value={autoTrackSettings.autoAddExpenses}
                  onValueChange={(val) => persistAutoTrackPatch({ autoAddExpenses: val })}
                  activeColor="#134E4A"
                />
              </View>

              <View style={[styles.switchRow, styles.borderBottom]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.settingLabel}>Auto-Add Credits (Income)</Text>
                  <Text style={styles.settingSubLabel}>Log credited, salary & refund alerts</Text>
                </View>
                <ModernToggle
                  value={autoTrackSettings.autoAddCredits}
                  onValueChange={(val) => persistAutoTrackPatch({ autoAddCredits: val })}
                  activeColor="#134E4A"
                />
              </View>

              <View style={[styles.switchRow, styles.borderBottom]}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={styles.settingLabel}>Continuous Background Running</Text>
                  <Text style={styles.settingSubLabel}>
                    Keep listener active & auto-recover missed messages on reopen
                  </Text>
                </View>
                <ModernToggle
                  value={autoTrackSettings.backgroundRunning}
                  onValueChange={async (val) => {
                    await persistAutoTrackPatch({ backgroundRunning: val });
                    if (val) {
                      await startContinuousBackgroundListener();
                      if (Platform.OS === 'android') {
                        await openBackgroundOptimizationSettings();
                      }
                    } else {
                      await stopContinuousBackgroundListener();
                    }
                  }}
                  activeColor="#134E4A"
                />
              </View>

              {/* Default Fallback Bank / Account */}
              <View style={[styles.autoRangeBox, styles.borderBottom]}>
                <Text style={styles.autoRangeTitle}>Default Fallback Bank / Account</Text>
                <Text style={styles.autoRangeSub}>
                  Used when an SMS or notification does not mention an account number or bank name.
                </Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <TouchableOpacity
                    style={[
                      styles.accountChip,
                      !autoTrackSettings.defaultAccountId && styles.accountChipActive,
                    ]}
                    onPress={() =>
                      persistAutoTrackPatch({ defaultAccountId: null, defaultAccountName: '' })
                    }
                  >
                    <Text
                      style={[
                        styles.accountChipText,
                        !autoTrackSettings.defaultAccountId && styles.accountChipTextActive,
                      ]}
                    >
                      None (Ask / Unlinked)
                    </Text>
                  </TouchableOpacity>
                  {accounts.map((acc) => {
                    const selected = autoTrackSettings.defaultAccountId === acc.id;
                    return (
                      <TouchableOpacity
                        key={acc.id}
                        style={[styles.accountChip, selected && styles.accountChipActive]}
                        onPress={() =>
                          persistAutoTrackPatch({
                            defaultAccountId: acc.id,
                            defaultAccountName: acc.name || acc.bankName || 'Account',
                          })
                        }
                      >
                        <Text
                          style={[
                            styles.accountChipText,
                            selected && styles.accountChipTextActive,
                          ]}
                        >
                          {acc.name || acc.bankName}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>

              {/* Permission Status + Quick Links + Missed Recovery */}
              {Platform.OS === 'android' ? (
                <View style={[styles.autoRangeBox, styles.borderBottom, { paddingBottom: 10 }]}>
                  <Text style={styles.autoLastSyncText}>
                    Notif Access: {permStatus.notificationAccess ? 'Granted' : 'Required'} • SMS Read:{' '}
                    {permStatus.smsAccess ? 'Granted' : 'Optional'} • Battery:{' '}
                    {permStatus.batteryOptimizationIgnored ? 'Unrestricted' : 'Optimized'}
                  </Text>
                </View>
              ) : (
                <View style={[styles.autoRangeBox, styles.borderBottom, { paddingBottom: 10 }]}>
                  <Text style={styles.autoLastSyncText}>
                    {"iOS does not allow reading bank SMS or other apps' notifications in the background. Use Paste SMS below to import transactions."}
                  </Text>
                </View>
              )}

              <View style={[styles.autoActionRow, styles.borderBottom]}>
                <TouchableOpacity
                  style={styles.autoSecondaryBtn}
                  onPress={() =>
                    Platform.OS === 'android'
                      ? openNotificationAccessSettings()
                      : Linking.openSettings()
                  }
                >
                  <Ionicons
                    name={permStatus.notificationAccess ? 'checkmark-circle' : 'notifications-outline'}
                    size={15}
                    color={permStatus.notificationAccess ? '#10B981' : Theme.colors.primary}
                  />
                  <Text style={styles.autoSecondaryBtnText}>
                    {Platform.OS === 'android'
                      ? permStatus.notificationAccess
                        ? 'Notif Access On'
                        : 'Notification Access'
                      : 'App Settings'}
                  </Text>
                </TouchableOpacity>
                {Platform.OS === 'android' && (
                  <TouchableOpacity
                    style={styles.autoSecondaryBtn}
                    onPress={openBackgroundOptimizationSettings}
                  >
                    <Ionicons
                      name={permStatus.batteryOptimizationIgnored ? 'checkmark-circle' : 'battery-charging-outline'}
                      size={15}
                      color={permStatus.batteryOptimizationIgnored ? '#10B981' : Theme.colors.primary}
                    />
                    <Text style={styles.autoSecondaryBtnText}>
                      {permStatus.batteryOptimizationIgnored ? 'Battery Unrestricted' : 'Battery Settings'}
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={styles.autoSecondaryBtn}
                  onPress={handleSyncMissedNow}
                  disabled={syncingAuto}
                >
                  {syncingAuto ? (
                    <ActivityIndicator size="small" color={Theme.colors.primary} />
                  ) : (
                    <Ionicons name="refresh" size={15} color={Theme.colors.primary} />
                  )}
                  <Text style={styles.autoSecondaryBtnText}>Sync Missed Now</Text>
                </TouchableOpacity>
              </View>

              {/* Past Date Range Sync & Clear */}
              <View style={styles.autoRangeBox}>
                <Text style={styles.autoRangeTitle}>Sync Past Date Range (No Duplicates)</Text>
                <Text style={styles.autoRangeSub}>
                  Safely import historical messages from a custom date range, or clear auto-tracked entries within that range.
                </Text>

                <View style={styles.dateRangeRow}>
                  <TouchableOpacity
                    style={styles.datePickerChip}
                    onPress={() => setShowStartPicker(true)}
                  >
                    <Text style={styles.datePickerLabel}>From</Text>
                    <Text style={styles.datePickerValue}>
                      {rangeStartDate.toLocaleDateString('en-IN')}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.datePickerChip}
                    onPress={() => setShowEndPicker(true)}
                  >
                    <Text style={styles.datePickerLabel}>To</Text>
                    <Text style={styles.datePickerValue}>
                      {rangeEndDate.toLocaleDateString('en-IN')}
                    </Text>
                  </TouchableOpacity>
                </View>

                {showStartPicker && (
                  <DateTimePicker
                    value={rangeStartDate}
                    mode="date"
                    maximumDate={new Date()}
                    onChange={(_e, selected) => {
                      setShowStartPicker(Platform.OS === 'ios');
                      if (selected) setRangeStartDate(selected);
                    }}
                  />
                )}
                {showEndPicker && (
                  <DateTimePicker
                    value={rangeEndDate}
                    mode="date"
                    maximumDate={new Date()}
                    onChange={(_e, selected) => {
                      setShowEndPicker(Platform.OS === 'ios');
                      if (selected) setRangeEndDate(selected);
                    }}
                  />
                )}

                <View style={styles.autoActionRowNoPad}>
                  <TouchableOpacity
                    style={[styles.autoPrimaryBtn, { flex: 1 }]}
                    onPress={() => handleSyncDateRange(null)}
                    disabled={syncingAuto}
                  >
                    {syncingAuto ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <>
                        <Ionicons name="calendar-outline" size={15} color="#FFFFFF" />
                        <Text style={styles.autoPrimaryBtnText}>Sync Date Range</Text>
                      </>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.autoSecondaryBtn}
                    onPress={() => setShowPasteModal(true)}
                    disabled={syncingAuto}
                  >
                    <Ionicons name="document-text-outline" size={15} color={Theme.colors.primary} />
                    <Text style={styles.autoSecondaryBtnText}>Paste SMS</Text>
                  </TouchableOpacity>
                </View>

                <TouchableOpacity
                  style={[
                    styles.autoSecondaryBtn,
                    {
                      marginTop: 8,
                      borderColor: '#FECACA',
                      backgroundColor: '#FEF2F2',
                      justifyContent: 'center',
                    },
                  ]}
                  onPress={handleClearAutoInRange}
                  disabled={syncingAuto}
                >
                  <Ionicons name="trash-outline" size={15} color="#DC2626" />
                  <Text style={[styles.autoSecondaryBtnText, { color: '#DC2626' }]}>
                    Clear Auto-Tracked in Range
                  </Text>
                </TouchableOpacity>

                {autoTrackSettings.lastSyncedAtMs && (
                  <Text style={styles.autoLastSyncText}>
                    Last synced: {new Date(autoTrackSettings.lastSyncedAtMs).toLocaleString('en-IN')}
                    {autoTrackSettings.lastSyncSummary
                      ? ` • +${autoTrackSettings.lastSyncSummary.addedExpenses || 0} exp, +${autoTrackSettings.lastSyncSummary.addedCredits || 0} cr (${autoTrackSettings.lastSyncSummary.skippedDuplicates || 0} dupes skipped)`
                      : ''}
                  </Text>
                )}
              </View>
            </>
          )}
        </View>
      </ScrollView>

      {/* Paste Historical Bank Messages Modal */}
      <Modal visible={showPasteModal} animationType="slide" transparent>
        <View style={styles.pasteModalOverlay}>
          <View style={styles.pasteModalCard}>
            <View style={styles.pasteModalHeader}>
              <Text style={styles.pasteModalTitle}>Import Past Bank Messages</Text>
              <TouchableOpacity onPress={() => setShowPasteModal(false)}>
                <Ionicons name="close" size={22} color="#71717A" />
              </TouchableOpacity>
            </View>
            <Text style={styles.pasteModalSub}>
              Paste bank/UPI SMS or notification lines below. Transactions will be logged within{' '}
              {rangeStartDate.toLocaleDateString('en-IN')} – {rangeEndDate.toLocaleDateString('en-IN')} with duplicate prevention.
            </Text>
            <TextInput
              style={styles.pasteInput}
              multiline
              numberOfLines={6}
              textAlignVertical="top"
              placeholder={
                'e.g.\nRs.450.00 debited from A/c XX1234 at Swiggy Ref 412345678\nINR 25,000 credited to A/c XX1234 Salary Ref 987654321'
              }
              placeholderTextColor="#9CA3AF"
              value={pasteText}
              onChangeText={setPasteText}
            />
            <View style={styles.autoActionRowNoPad}>
              <TouchableOpacity
                style={[styles.autoSecondaryBtn, { flex: 1 }]}
                onPress={() => setShowPasteModal(false)}
              >
                <Text style={styles.autoSecondaryBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.autoPrimaryBtn, { flex: 1 }]}
                onPress={handlePasteImport}
              >
                <Text style={styles.autoPrimaryBtnText}>Import & Deduplicate</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Theme.colors.background,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: Theme.radius.xl,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    overflow: 'hidden',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  borderBottom: {
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  settingLabel: {
    fontSize: 14,
    fontFamily: 'Manrope_600SemiBold',
    color: '#18181B',
  },
  settingSubLabel: {
    fontSize: 12,
    fontFamily: 'Manrope_500Medium',
    color: '#71717A',
    marginTop: 2,
  },
  toggleTrack: {
    width: 48,
    height: 28,
    borderRadius: 14,
    padding: 2,
    justifyContent: 'center',
  },
  toggleThumb: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
  },
  toggleThumbActive: {
    transform: [{ translateX: 20 }],
  },
  autoActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  autoActionRowNoPad: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
  },
  autoPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: Theme.colors.primary,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: Theme.radius.md,
  },
  autoPrimaryBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontFamily: 'Manrope_600SemiBold',
  },
  autoSecondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F4F4F5',
    borderWidth: 1,
    borderColor: '#E4E4E7',
    paddingVertical: 9,
    paddingHorizontal: 11,
    borderRadius: Theme.radius.md,
  },
  autoSecondaryBtnText: {
    color: Theme.colors.primary,
    fontSize: 12,
    fontFamily: 'Manrope_600SemiBold',
  },
  autoRangeBox: {
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  autoRangeTitle: {
    fontSize: 13,
    fontFamily: 'Manrope_600SemiBold',
    color: '#18181B',
  },
  autoRangeSub: {
    fontSize: 12,
    fontFamily: 'Manrope_500Medium',
    color: '#71717A',
    marginTop: 2,
    marginBottom: 10,
  },
  dateRangeRow: {
    flexDirection: 'row',
    gap: 10,
  },
  datePickerChip: {
    flex: 1,
    backgroundColor: '#F7F6F2',
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  datePickerLabel: {
    fontSize: 10,
    fontFamily: 'Manrope_600SemiBold',
    color: '#71717A',
  },
  datePickerValue: {
    fontSize: 13,
    fontFamily: 'Manrope_600SemiBold',
    color: '#18181B',
    marginTop: 2,
  },
  autoLastSyncText: {
    fontSize: 11,
    fontFamily: 'Manrope_500Medium',
    color: '#71717A',
    marginTop: 10,
  },
  accountChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: '#E4E4E7',
    backgroundColor: '#F4F4F5',
    marginRight: 8,
  },
  accountChipActive: {
    backgroundColor: Theme.colors.primary,
    borderColor: Theme.colors.primary,
  },
  accountChipText: {
    fontSize: 12,
    fontFamily: 'Manrope_600SemiBold',
    color: '#18181B',
  },
  accountChipTextActive: {
    color: '#FFFFFF',
  },
  pasteModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    padding: 18,
  },
  pasteModalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
  },
  pasteModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  pasteModalTitle: {
    fontSize: 16,
    fontFamily: 'Manrope_700Bold',
    color: '#18181B',
  },
  pasteModalSub: {
    fontSize: 12,
    fontFamily: 'Manrope_500Medium',
    color: '#71717A',
    marginBottom: 12,
    lineHeight: 17,
  },
  pasteInput: {
    minHeight: 130,
    maxHeight: 220,
    backgroundColor: '#F7F6F2',
    borderRadius: 12,
    padding: 12,
    fontSize: 13,
    fontFamily: 'Manrope_500Medium',
    color: '#18181B',
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
});

export default AutoTrackSettingsScreen;
