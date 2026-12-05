import { Ionicons } from '@expo/vector-icons';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Theme } from '../../theme/theme';

const PRO_HIGHLIGHTS = [
  {
    icon: 'analytics-outline',
    title: 'Advanced Insights & Forecasting',
    desc: 'AI-powered spending trends, cashflow projections & net worth milestones.',
  },
  {
    icon: 'document-text-outline',
    title: 'Custom Reports & Tax Exports',
    desc: 'Branded PDF & Excel statements for personal, family & investment portfolios.',
  },
  {
    icon: 'sync-outline',
    title: 'Automated Portfolio & CAS Sync',
    desc: 'Effortless mutual fund, stock, and policy updates in one place.',
  },
  {
    icon: 'cloud-done-outline',
    title: 'Priority Cloud Backup',
    desc: 'Encrypted multi-device sync with automated scheduled snapshots.',
  },
];

const ProComingSoonModal = ({ visible, onClose }) => {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.card} onPress={() => {}}>
          <TouchableOpacity
            style={styles.closeBtn}
            onPress={onClose}
            accessibilityLabel="Close KOSH Pro modal"
          >
            <Ionicons name="close" size={20} color={Theme.colors.textMuted} />
          </TouchableOpacity>

          <View style={styles.badge}>
            <Ionicons name="sparkles" size={13} color={Theme.colors.primary} />
            <Text style={styles.badgeText}>COMING SOON</Text>
          </View>

          <Text style={styles.title}>KOSH Pro</Text>
          <Text style={styles.subtitle}>
            We are crafting an elevated experience for power users and families. Stay tuned!
          </Text>

          <View style={styles.list}>
            {PRO_HIGHLIGHTS.map((item) => (
              <View key={item.title} style={styles.featureRow}>
                <View style={styles.featureIconWrap}>
                  <Ionicons name={item.icon} size={18} color={Theme.colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.featureTitle}>{item.title}</Text>
                  <Text style={styles.featureDesc}>{item.desc}</Text>
                </View>
              </View>
            ))}
          </View>

          <TouchableOpacity
            style={styles.ctaBtn}
            onPress={onClose}
            activeOpacity={0.85}
          >
            <Text style={styles.ctaText}>Got It</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: Theme.colors.surface,
    borderRadius: Theme.borderRadius.xl || 20,
    padding: 22,
    borderWidth: 1,
    borderColor: Theme.colors.border,
  },
  closeBtn: {
    position: 'absolute',
    top: 14,
    right: 14,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Theme.colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  badge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: Theme.colors.primaryLight,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    marginBottom: 10,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.7,
    color: Theme.colors.primary,
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
    color: Theme.colors.textPrimary,
  },
  subtitle: {
    fontSize: 13,
    color: Theme.colors.textSecondary,
    marginTop: 4,
    lineHeight: 19,
  },
  list: {
    marginTop: 18,
    gap: 12,
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  featureIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: Theme.colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  featureTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    color: Theme.colors.textPrimary,
  },
  featureDesc: {
    fontSize: 12,
    color: Theme.colors.textSecondary,
    marginTop: 2,
    lineHeight: 17,
  },
  ctaBtn: {
    marginTop: 22,
    backgroundColor: Theme.colors.primary,
    borderRadius: Theme.borderRadius.md,
    paddingVertical: 13,
    alignItems: 'center',
  },
  ctaText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});

export default ProComingSoonModal;
