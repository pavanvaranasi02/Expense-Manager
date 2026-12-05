import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View} from 'react-native';
import { AppAlert as Alert } from "../../components/ui/AppAlert";
import { SafeAreaView } from 'react-native-safe-area-context';
import AppButton from '../../components/ui/AppButton';
import ScreenHeader from '../../components/ui/ScreenHeader';
import SurfaceCard from '../../components/ui/SurfaceCard';
import { deleteExpense, getExpenses, updateExpense } from '../../services/expenseService';
import { deleteIncome, getIncomes } from '../../services/incomeService';
import { addInvestment, INVESTMENT_TYPES } from '../../services/investmentService';
import { Theme } from '../../theme/theme';

const getOutlineIcon = (rawIcon, isIncome) => {
  if (rawIcon && rawIcon.length > 2 && !/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(rawIcon)) {
    return rawIcon;
  }
  return isIncome ? 'arrow-down-circle-outline' : 'receipt-outline';
};

const TransactionDetailScreen = ({ navigation, route }) => {
  const routeTxn = route?.params?.expense || route?.params?.income;
  const [txn, setTxn] = useState(routeTxn);
  const [showInvestModal, setShowInvestModal] = useState(false);
  const [selectedInvType, setSelectedInvType] = useState(INVESTMENT_TYPES[0]);
  const [invName, setInvName] = useState('');
  const [invPlatform, setInvPlatform] = useState('');
  const [converting, setConverting] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      const refreshTxn = async () => {
        if (!routeTxn?.id) return;
        const isInc = routeTxn.type === 'income' || !!routeTxn.sourceName;
        if (isInc) {
          const list = await getIncomes();
          const updated = Array.isArray(list) ? list.find((i) => i.id === routeTxn.id) : null;
          if (active && updated) setTxn(updated);
        } else {
          const list = await getExpenses();
          const updated = Array.isArray(list) ? list.find((e) => e.id === routeTxn.id) : null;
          if (active && updated) setTxn(updated);
        }
      };
      refreshTxn();
      return () => {
        active = false;
      };
    }, [routeTxn]),
  );

  if (!txn) return null;

  const isIncome = txn.type === 'income' || !!txn.sourceName;
  const isTransfer = txn.type === 'transfer' || txn.isTransfer === true;

  const formatDate = (d) => {
    if (!d) return '';
    let date;
    if (typeof d === 'string') {
      date = new Date(d);
    } else if (d instanceof Date) {
      date = d;
    } else if (d.toDate && typeof d.toDate === 'function') {
      date = d.toDate();
    } else if (d.seconds) {
      date = new Date(d.seconds * 1000);
    } else {
      date = new Date(d);
    }
    if (isNaN(date.getTime())) return 'Invalid date';

    return date.toLocaleDateString('en-IN', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  };

  const handleEdit = () => {
    if (isIncome) {
      navigation.navigate('AddIncomeModal', { income: txn });
    } else {
      navigation.navigate('AddExpenseModal', { expense: txn });
    }
  };

  const handleOpenConvertModal = () => {
    const fallbackName = txn.note
      ? txn.note.replace(/^\[Auto\]\s*/i, '').slice(0, 40)
      : txn.categoryName || 'Investment';
    setInvName(fallbackName);
    setInvPlatform('');
    setSelectedInvType(INVESTMENT_TYPES[0]);
    setShowInvestModal(true);
  };

  const handleConfirmConvertToInvestment = async () => {
    if (!invName.trim()) {
      Alert.alert('Name Required', 'Please enter a name for this investment.');
      return;
    }
    setConverting(true);
    try {
      const invRes = await addInvestment({
        name: invName.trim(),
        type: selectedInvType.id,
        typeName: selectedInvType.name,
        typeIcon: selectedInvType.icon,
        platform: invPlatform.trim() || null,
        investedAmount: txn.amount,
        currentValue: txn.amount,
        startDate: typeof txn.date === 'string' ? txn.date : new Date(txn.date || Date.now()).toISOString(),
        notes: txn.note || '',
      });
      if (!invRes?.success) {
        Alert.alert('Conversion Failed', invRes?.error || 'Could not create investment.');
        return;
      }
      const delRes = await deleteExpense(txn.id, txn);
      if (!delRes?.success) {
        Alert.alert('Partial Update', 'Investment created, but failed to remove original expense.');
        return;
      }
      setShowInvestModal(false);
      Alert.alert('Converted to Investment', `Moved ₹${(txn.amount || 0).toLocaleString('en-IN')} to Portfolio (${selectedInvType.name}).`, [
        { text: 'OK', onPress: () => navigation.goBack() },
      ]);
    } finally {
      setConverting(false);
    }
  };

  const handleMarkAsTransfer = () => {
    Alert.alert(
      'Mark as Transfer?',
      'This will reclassify this expense as a Transfer / Bill Payment so it is excluded from regular spending totals.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Mark as Transfer',
          onPress: async () => {
            const res = await updateExpense(
              txn.id,
              {
                ...txn,
                isTransfer: true,
                transactionType: 'transfer',
              },
              txn
            );
            if (res?.success) {
              setTxn((prev) => ({ ...prev, isTransfer: true, transactionType: 'transfer' }));
            } else {
              Alert.alert('Update Failed', res?.error || 'Could not update transaction.');
            }
          },
        },
      ]
    );
  };

  const handleDelete = () => {
    Alert.alert(
      `Delete ${isIncome ? 'Income' : 'Expense'}`,
      'Are you sure? This will restore the account balance.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const result = isIncome
              ? await deleteIncome(txn.id, txn)
              : await deleteExpense(txn.id, txn);
            if (result.success) navigation.goBack();
            else Alert.alert('Error', result.error);
          },
        },
      ]
    );
  };

  const iconName = getOutlineIcon(isIncome ? txn.sourceIcon : txn.categoryIcon, isIncome);
  const accentColor = isIncome
    ? Theme.colors.success
    : isTransfer
    ? Theme.colors.primary
    : Theme.colors.error;

  const rows = [
    { label: 'Date', value: formatDate(txn.date), icon: 'calendar-outline' },
    { label: 'Account', value: txn.accountName || 'Unknown', icon: 'card-outline' },
    !isIncome && {
      label: 'Payment',
      value: txn.paymentMode?.replace('_', ' ') || 'Other',
      icon: 'wallet-outline',
    },
    !isIncome && {
      label: 'Classification',
      value: isTransfer ? 'Transfer / Bill Payment' : txn.isCredit ? 'Credit Card (Debt)' : 'Direct Payment',
      icon: 'swap-horizontal-outline',
    },
    txn.note && {
      label: 'Note',
      value: txn.note,
      icon: 'document-text-outline',
    },
  ].filter(Boolean);

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <ScreenHeader
        title={isIncome ? 'Income Detail' : isTransfer ? 'Transfer Detail' : 'Expense Detail'}
        showBack
        navigation={navigation}
        rightActions={
          <TouchableOpacity onPress={handleDelete} style={styles.trashBtn} hitSlop={8}>
            <Ionicons name="trash-outline" size={18} color={Theme.colors.error} />
          </TouchableOpacity>
        }
      />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.amountSection}>
          <View style={styles.iconBadge}>
            <Ionicons name={iconName} size={26} color={accentColor} />
          </View>
          <Text style={[styles.amount, { color: accentColor }]}>
            {isIncome ? '+' : '-'}₹{(txn.amount || 0).toLocaleString('en-IN')}
          </Text>
          <Text style={styles.category}>
            {isIncome ? txn.sourceName : txn.categoryName}
          </Text>
        </View>

        <SurfaceCard padding={0} style={styles.detailCard}>
          {rows.map((item, i) => (
            <View
              key={item.label}
              style={[styles.detailRow, i > 0 && styles.detailBorder]}
            >
              <View style={styles.detailLeft}>
                <Ionicons name={item.icon} size={17} color={Theme.colors.textMuted} />
                <Text style={styles.detailLabel}>{item.label}</Text>
              </View>
              <Text style={styles.detailValue}>{item.value}</Text>
            </View>
          ))}
        </SurfaceCard>

        <AppButton
          title={`Edit ${isIncome ? 'Income' : 'Expense'}`}
          icon="create-outline"
          onPress={handleEdit}
          style={{ marginBottom: 10 }}
        />

        {!isIncome && (
          <AppButton
            title="Convert to Investment"
            icon="trending-up-outline"
            variant="secondary"
            onPress={handleOpenConvertModal}
            style={{ marginBottom: 10 }}
          />
        )}

        {!isIncome && !isTransfer && (
          <AppButton
            title="Mark as Transfer"
            icon="swap-horizontal-outline"
            variant="secondary"
            onPress={handleMarkAsTransfer}
            style={{ marginBottom: 10 }}
          />
        )}

        <AppButton
          title={`Delete ${isIncome ? 'Income' : 'Expense'}`}
          icon="trash-outline"
          variant="danger"
          onPress={handleDelete}
        />
      </ScrollView>

      <Modal visible={showInvestModal} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Convert to Investment</Text>
              <TouchableOpacity onPress={() => setShowInvestModal(false)}>
                <Ionicons name="close" size={22} color={Theme.colors.textMuted} />
              </TouchableOpacity>
            </View>
            <Text style={styles.modalSub}>
              Moves ₹{(txn.amount || 0).toLocaleString('en-IN')} into your Portfolio and removes this expense (restoring the account balance).
            </Text>

            <Text style={styles.inputLabel}>Investment Name</Text>
            <TextInput
              style={styles.input}
              value={invName}
              onChangeText={setInvName}
              placeholder="e.g. Nifty 50 SIP"
              placeholderTextColor={Theme.colors.textMuted}
            />

            <Text style={styles.inputLabel}>Platform (Optional)</Text>
            <TextInput
              style={styles.input}
              value={invPlatform}
              onChangeText={setInvPlatform}
              placeholder="e.g. Zerodha, Groww, HDFC"
              placeholderTextColor={Theme.colors.textMuted}
            />

            <Text style={styles.inputLabel}>Investment Type</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginBottom: 16 }}
            >
              {INVESTMENT_TYPES.map((t) => {
                const active = selectedInvType.id === t.id;
                return (
                  <TouchableOpacity
                    key={t.id}
                    onPress={() => setSelectedInvType(t)}
                    style={[
                      styles.typeChip,
                      active && styles.typeChipActive,
                    ]}
                  >
                    <Text style={[styles.typeChipText, active && styles.typeChipTextActive]}>
                      {t.icon} {t.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => setShowInvestModal(false)}
                disabled={converting}
              >
                <Text style={styles.modalBtnCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnPrimary]}
                onPress={handleConfirmConvertToInvestment}
                disabled={converting}
              >
                {converting ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text style={styles.modalBtnPrimaryText}>Convert</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Theme.colors.background },
  trashBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Theme.colors.errorLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: Theme.layout.screenPaddingHorizontal,
    paddingBottom: 40,
  },
  amountSection: {
    alignItems: 'center',
    paddingVertical: 28,
    borderBottomWidth: 1,
    borderBottomColor: Theme.colors.border,
    marginBottom: 20,
  },
  iconBadge: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: Theme.colors.surface,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  amount: {
    ...Theme.typography.presets.heroAmount,
  },
  category: {
    ...Theme.typography.presets.bodyMedium,
    color: Theme.colors.textMuted,
    marginTop: 4,
  },
  detailCard: {
    marginBottom: 24,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  detailBorder: {
    borderTopWidth: 1,
    borderTopColor: Theme.colors.borderSubtle,
  },
  detailLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  detailLabel: {
    ...Theme.typography.presets.body,
    color: Theme.colors.textMuted,
  },
  detailValue: {
    ...Theme.typography.presets.rowTitle,
    color: Theme.colors.text,
    maxWidth: '58%',
    textAlign: 'right',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: {
    backgroundColor: Theme.colors.surface,
    borderRadius: Theme.radius.xl,
    padding: 18,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  modalTitle: {
    ...Theme.typography.presets.sectionTitle,
    color: Theme.colors.text,
  },
  modalSub: {
    ...Theme.typography.presets.caption,
    color: Theme.colors.textMuted,
    marginBottom: 14,
    lineHeight: 18,
  },
  inputLabel: {
    ...Theme.typography.presets.caption,
    color: Theme.colors.textSecondary,
    fontFamily: Theme.typography.fontFamily.semiBold,
    marginBottom: 6,
  },
  input: {
    backgroundColor: Theme.colors.canvasRecessed,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: Theme.colors.text,
    marginBottom: 12,
  },
  typeChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: Theme.radius.md,
    borderWidth: 1,
    borderColor: Theme.colors.border,
    backgroundColor: Theme.colors.surfaceSubtle,
    marginRight: 8,
  },
  typeChipActive: {
    backgroundColor: Theme.colors.primary,
    borderColor: Theme.colors.primary,
  },
  typeChipText: {
    fontSize: 12,
    fontFamily: Theme.typography.fontFamily.semiBold,
    color: Theme.colors.text,
  },
  typeChipTextActive: {
    color: '#FFFFFF',
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
  },
  modalBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: Theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBtnCancel: {
    backgroundColor: Theme.colors.surfaceSubtle,
    borderWidth: 1,
    borderColor: Theme.colors.border,
  },
  modalBtnCancelText: {
    color: Theme.colors.text,
    fontFamily: Theme.typography.fontFamily.semiBold,
  },
  modalBtnPrimary: {
    backgroundColor: Theme.colors.primary,
  },
  modalBtnPrimaryText: {
    color: '#FFFFFF',
    fontFamily: Theme.typography.fontFamily.semiBold,
  },
});

export default TransactionDetailScreen;
