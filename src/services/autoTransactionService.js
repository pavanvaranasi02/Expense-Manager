import AsyncStorage from '@react-native-async-storage/async-storage';
import { DeviceEventEmitter, Linking, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db } from '../config/firebase';
import { getAccounts } from './accountService';
import { logUserAction } from './activityLogService';
import { addExpense, deleteExpense, getExpenses } from './expenseService';
import { toPaise } from './financialCalculationService';
import { addIncome, deleteIncome, getIncomes } from './incomeService';
import { getLocalProfile, isLocalMode, saveLocalProfile } from './localStorageService';
import { forgetIdempotencyKey, clearIdempotencyLocks } from './transactionValidation';

const SETTINGS_KEY_PREFIX = 'kosh_auto_track_settings_';
const PROCESSED_KEYS_PREFIX = 'kosh_auto_track_processed_';
const PENDING_QUEUE_PREFIX = 'kosh_auto_track_queue_';
const MAX_PROCESSED_KEYS = 5000;

export const DEFAULT_AUTO_TRACK_SETTINGS = {
  enabled: false,
  backgroundRunning: false,
  notificationAccessGranted: false,
  autoAddExpenses: true,
  autoAddCredits: true,
  defaultAccountId: null,
  defaultAccountName: '',
  lastSyncedAtMs: null,
  lastSyncSummary: null,
};

const getUserId = (explicitUserId = null) => {
  if (explicitUserId) return explicitUserId;
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Not authenticated');
  return uid;
};

// ============ SETTINGS PERSISTENCE ============
export const getAutoTrackSettings = async (explicitUserId = null) => {
  try {
    const userId = getUserId(explicitUserId);
    const raw = await AsyncStorage.getItem(`${SETTINGS_KEY_PREFIX}${userId}`);
    const localSettings = raw ? JSON.parse(raw) : {};

    if (isLocalMode()) {
      const profile = await getLocalProfile(userId);
      return {
        ...DEFAULT_AUTO_TRACK_SETTINGS,
        ...(profile?.autoTrackSettings || {}),
        ...localSettings,
      };
    }

    if (raw) {
      return {
        ...DEFAULT_AUTO_TRACK_SETTINGS,
        ...localSettings,
      };
    }

    const snap = await getDoc(doc(db, 'users', userId));
    if (snap.exists()) {
      const cloudSettings = snap.data()?.autoTrackSettings || {};
      const merged = { ...DEFAULT_AUTO_TRACK_SETTINGS, ...cloudSettings };
      await AsyncStorage.setItem(`${SETTINGS_KEY_PREFIX}${userId}`, JSON.stringify(merged));
      return merged;
    }

    return { ...DEFAULT_AUTO_TRACK_SETTINGS };
  } catch (error) {
    console.log('❌ Get auto-track settings error:', error);
    return { ...DEFAULT_AUTO_TRACK_SETTINGS };
  }
};

export const updateAutoTrackSettings = async (patch, explicitUserId = null) => {
  try {
    const userId = getUserId(explicitUserId);
    const current = await getAutoTrackSettings(userId);
    const updated = { ...current, ...patch };

    await AsyncStorage.setItem(`${SETTINGS_KEY_PREFIX}${userId}`, JSON.stringify(updated));

    if (isLocalMode()) {
      await saveLocalProfile(userId, { autoTrackSettings: updated }, true);
    } else {
      await setDoc(
        doc(db, 'users', userId),
        {
          autoTrackSettings: updated,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    const flagChanged = ['enabled', 'backgroundRunning', 'autoAddExpenses', 'autoAddCredits'].some(
      (k) => k in patch && patch[k] !== current[k]
    );
    if (flagChanged) {
      logUserAction({
        action: 'AUTO_TRACK_SETTINGS',
        entity: 'auto_track',
        summary: `Auto-track settings updated (enabled=${updated.enabled}, bg=${updated.backgroundRunning})`,
        previousState: {
          enabled: current.enabled,
          backgroundRunning: current.backgroundRunning,
          autoAddExpenses: current.autoAddExpenses,
          autoAddCredits: current.autoAddCredits,
        },
        nextState: {
          enabled: updated.enabled,
          backgroundRunning: updated.backgroundRunning,
          autoAddExpenses: updated.autoAddExpenses,
          autoAddCredits: updated.autoAddCredits,
        },
        source: 'auto_track',
        explicitUserId: userId,
      });
    }

    return { success: true, settings: updated };
  } catch (error) {
    console.log('❌ Update auto-track settings error:', error);
    return { success: false, error: error.message };
  }
};

// ============ PERSISTENT DEDUPLICATION STORE ============
const loadProcessedMap = async (userId) => {
  try {
    const raw = await AsyncStorage.getItem(`${PROCESSED_KEYS_PREFIX}${userId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const saveProcessedMap = async (userId, map) => {
  try {
    const entries = Object.entries(map);
    if (entries.length > MAX_PROCESSED_KEYS) {
      entries.sort((a, b) => (b[1] || 0) - (a[1] || 0));
      const trimmed = Object.fromEntries(entries.slice(0, MAX_PROCESSED_KEYS));
      await AsyncStorage.setItem(`${PROCESSED_KEYS_PREFIX}${userId}`, JSON.stringify(trimmed));
      return;
    }
    await AsyncStorage.setItem(`${PROCESSED_KEYS_PREFIX}${userId}`, JSON.stringify(map));
  } catch (error) {
    console.log('⚠️ Failed to persist deduplication keys:', error);
  }
};

// Simple deterministic 32-bit FNV-1a hash for compact idempotency keys
const hashString = (str) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
};

export const buildTransactionFingerprint = (parsed, message = {}) => {
  const amountPaise = toPaise(parsed.amount);
  const msgDate = parsed.date ? new Date(parsed.date) : new Date();
  const minuteBucket = Math.floor(msgDate.getTime() / 60000);
  const refPart = parsed.referenceId ? parsed.referenceId.toLowerCase().trim() : '';
  const merchantPart = (parsed.merchant || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 24);
  const accountPart = (parsed.accountLast4 || '').replace(/[^0-9]/g, '');

  // Prefer reference ID (UTR / UPI Ref / Txn ID) when present so SMS + app notification
  // for the exact same bank transaction produce the identical fingerprint.
  const base = refPart
    ? `${parsed.kind}|${amountPaise}|ref:${refPart}`
    : `${parsed.kind}|${amountPaise}|m:${minuteBucket}|a:${accountPart}|mer:${merchantPart}`;

  const nativeId = message?.id ? `|id:${String(message.id)}` : '';
  return `auto_${hashString(base)}${refPart ? '' : nativeId ? `_${hashString(nativeId)}` : ''}`;
};

// ============ MESSAGE / NOTIFICATION PARSER ============
const OTP_OR_NON_TXN_REGEX = /\b(otp|one time password|verification code|do not share|login code|request for|declined|failed|unsuccessful|insufficient funds|payment reminder|due date|minimum due)\b/i;

const FASTAG_OR_TOLL_REGEX = /\b(fastag|toll\s+paid|toll\s+plaza|bank\s+tag|netc|nhai)\b/i;

const DEBIT_PATTERNS = [
  /\b(debited|spent|paid|withdrawn|deducted|charged|purchase|sent|transferred to|autopay|dr\.?)\b/i,
  /\bpaid\s+rs\.?/i,
  /\btxn\s+of\s+(?:rs\.?|inr|₹)/i,
];

const CREDIT_PATTERNS = [
  /\b(credited|received|deposited|refund(?:ed)?|cashback|reversed|cr\.?|added to)\b/i,
];

const AMOUNT_PATTERNS = [
  /(?:₹|rs\.?|inr)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  /(?:amount\s*(?:of|:)?\s*(?:₹|rs\.?|inr)?\s*)([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  /\b([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:debited|credited|spent|paid|received)\b/i,
];

const REF_PATTERNS = [
  /(?:utr|upi\s*ref(?:\s*no\.?)?|ref(?:\s*no\.?|\s*id)?|txn\s*(?:id|no\.?)|rrn)\s*[:#-]?\s*([a-z0-9]{6,24})/i,
];

const ACCOUNT_LAST4_PATTERNS = [
  /(?:a\/c|acct?|account|card)\s*(?:no\.?)?\s*(?:ending\s*(?:with|in)?|[*xX]+)\s*([0-9]{4})/i,
  /(?:xx|x|\*)\s*([0-9]{4})\b/i,
];

const CATEGORY_KEYWORDS = [
  { categoryId: 'food', categoryName: 'Food & Dining', categoryIcon: '🍕', keywords: ['swiggy', 'zomato', 'restaurant', 'cafe', 'coffee', 'starbucks', 'dominos', 'pizza', 'kfc', 'mcdonald', 'bakery', 'food', 'dining', 'eat'] },
  { categoryId: 'groceries', categoryName: 'Groceries', categoryIcon: '🥬', keywords: ['blinkit', 'zepto', 'instamart', 'bigbasket', 'dmart', 'grocery', 'supermarket', 'reliance fresh', 'more ', 'milk'] },
  { categoryId: 'fuel', categoryName: 'Fuel', categoryIcon: '⛽', keywords: ['petrol', 'diesel', 'fuel', 'hpcl', 'bpcl', 'iocl', 'shell', 'indian oil'] },
  { categoryId: 'travel', categoryName: 'Travel', categoryIcon: '🚗', keywords: ['uber', 'ola', 'rapido', 'metro', 'irctc', 'indigo', 'air india', 'fastag', 'toll', 'parking'] },
  { categoryId: 'shopping', categoryName: 'Shopping', categoryIcon: '🛒', keywords: ['amazon', 'flipkart', 'myntra', 'ajio', 'nykaa', 'meesho', 'tata cliq', 'mall', 'store', 'retail'] },
  { categoryId: 'bills', categoryName: 'Bills & Utilities', categoryIcon: '📱', keywords: ['electricity', 'water', 'gas', 'broadband', 'wifi', 'airtel', 'jio', 'vi ', 'recharge', 'bill', 'dth', 'bescom', 'tatapower'] },
  { categoryId: 'subscription', categoryName: 'Subscriptions', categoryIcon: '🔄', keywords: ['netflix', 'prime', 'hotstar', 'spotify', 'youtube', 'icloud', 'google one', 'subscription', 'autopay'] },
  { categoryId: 'entertainment', categoryName: 'Entertainment', categoryIcon: '🎬', keywords: ['bookmyshow', 'pvr', 'inox', 'cinema', 'movie'] },
  { categoryId: 'health', categoryName: 'Health', categoryIcon: '🏥', keywords: ['pharmacy', 'apollo', 'pharmeasy', '1mg', 'hospital', 'clinic', 'doctor', 'medical', 'medplus'] },
  { categoryId: 'rent', categoryName: 'Rent', categoryIcon: '🏠', keywords: ['rent', 'nobroker', 'mygate'] },
  { categoryId: 'emi', categoryName: 'EMI', categoryIcon: '🏦', keywords: ['emi', 'loan', 'bajaj finserv'] },
  { categoryId: 'investment', categoryName: 'Investment', categoryIcon: '📉', keywords: ['zerodha', 'groww', 'kuvera', 'kite', 'sip', 'mutual fund', 'coin'] },
];

const INCOME_SOURCE_KEYWORDS = [
  { source: 'salary', sourceName: 'Salary', sourceIcon: '💼', keywords: ['salary', 'payroll', 'stipend'] },
  { source: 'refund', sourceName: 'Refund', sourceIcon: '🔄', keywords: ['refund', 'reversed', 'reversal'] },
  { source: 'cashback', sourceName: 'Cashback / Reward', sourceIcon: '💸', keywords: ['cashback', 'reward'] },
  { source: 'interest', sourceName: 'Interest', sourceIcon: '🏦', keywords: ['interest'] },
  { source: 'dividend', sourceName: 'Dividend', sourceIcon: '💹', keywords: ['dividend'] },
];

const inferCategory = (text) => {
  const lower = text.toLowerCase();
  for (const cat of CATEGORY_KEYWORDS) {
    if (cat.keywords.some((kw) => lower.includes(kw))) {
      return {
        categoryId: cat.categoryId,
        categoryName: cat.categoryName,
        categoryIcon: cat.categoryIcon,
      };
    }
  }
  return {
    categoryId: 'other',
    categoryName: 'Auto Tracked',
    categoryIcon: '🤖',
  };
};

const inferIncomeSource = (text) => {
  const lower = text.toLowerCase();
  for (const src of INCOME_SOURCE_KEYWORDS) {
    if (src.keywords.some((kw) => lower.includes(kw))) {
      return {
        source: src.source,
        sourceName: src.sourceName,
        sourceIcon: src.sourceIcon,
      };
    }
  }
  return {
    source: 'other',
    sourceName: 'Auto Credit',
    sourceIcon: '💰',
  };
};

const extractMerchant = (text) => {
  const patterns = [
    /\b(?:at|to|towards)\s+([A-Za-z0-9@._&\-\s]{2,36}?)(?:\s+(?:on|via|using|ref|utr|avl|bal|is|for)\b|[.,;]|$)/i,
    /\b(?:from)\s+([A-Za-z0-9@._&\-\s]{2,36}?)(?:\s+(?:on|via|to|ref|utr|avl|bal)\b|[.,;]|$)/i,
    /\bvpa\s+([a-z0-9._-]+@[a-z0-9]+)/i,
  ];
  for (const pat of patterns) {
    const match = text.match(pat);
    if (match && match[1]) {
      const cleaned = match[1].trim();
      if (cleaned.length >= 2 && !/^(your|account|a\/c|card|bank)$/i.test(cleaned)) {
        return cleaned;
      }
    }
  }
  return '';
};

const matchAccount = (text, accountLast4, accounts = [], defaultAccountId = null) => {
  if (!Array.isArray(accounts) || accounts.length === 0) return null;
  const lower = text.toLowerCase();

  if (accountLast4) {
    const byLast4 = accounts.find((acc) => {
      const num = String(acc.accountNumber || acc.debitCardLast4 || '').replace(/[^0-9]/g, '');
      return num.length >= 4 && num.slice(-4) === accountLast4;
    });
    if (byLast4) return byLast4;
  }

  const byBankOrName = accounts.find((acc) => {
    const bank = (acc.bankName || '').trim().toLowerCase();
    const name = (acc.name || '').trim().toLowerCase();
    return (bank && bank.length >= 3 && lower.includes(bank)) || (name && name.length >= 3 && lower.includes(name));
  });
  if (byBankOrName) return byBankOrName;

  if (defaultAccountId) {
    const byConfiguredDefault = accounts.find((acc) => acc.id === defaultAccountId);
    if (byConfiguredDefault) return byConfiguredDefault;
  }

  return accounts.find((acc) => acc.isDefault) || null;
};

export const parseTransactionMessage = (message, accounts = [], options = {}) => {
  if (!message) return null;
  const title = String(message.title || message.sender || '').trim();
  const body = String(message.body || message.text || message.message || '').trim();
  const combined = [title, body].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();

  if (!combined || combined.length < 8) return null;
  if (OTP_OR_NON_TXN_REGEX.test(combined)) return null;
  if (FASTAG_OR_TOLL_REGEX.test(combined)) return null;

  // Determine direction (debit vs credit)
  const isDebit = DEBIT_PATTERNS.some((re) => re.test(combined));
  const isCredit = CREDIT_PATTERNS.some((re) => re.test(combined));
  if (!isDebit && !isCredit) return null;

  // If both appear (e.g. "debited from A/c, credited to merchant"), prioritize user's A/c debit
  let kind = 'expense';
  if (isCredit && !isDebit) {
    kind = 'income';
  } else if (isCredit && isDebit) {
    const debitIdx = combined.search(/\b(debited|spent|paid|withdrawn|deducted)\b/i);
    const creditIdx = combined.search(/\b(credited|received|deposited|refund)\b/i);
    kind = creditIdx !== -1 && (debitIdx === -1 || creditIdx < debitIdx) ? 'income' : 'expense';
  }

  // Extract amount (strip trailing available-balance clause so balance isn't matched)
  const textWithoutBalance = combined.replace(/\b(?:avl|avbl|available|clear|ledger|current)\s*\.?\s*bal(?:ance)?\b[\s\S]*$/i, '');
  let amount = null;
  for (const pat of AMOUNT_PATTERNS) {
    const match = (textWithoutBalance || combined).match(pat);
    if (match && match[1]) {
      const num = parseFloat(match[1].replace(/,/g, ''));
      if (Number.isFinite(num) && num > 0) {
        amount = num;
        break;
      }
    }
  }
  if (!amount) return null;

  // Reference ID
  let referenceId = '';
  for (const pat of REF_PATTERNS) {
    const match = combined.match(pat);
    if (match && match[1]) {
      referenceId = match[1].trim();
      break;
    }
  }

  // Account last 4
  let accountLast4 = '';
  for (const pat of ACCOUNT_LAST4_PATTERNS) {
    const match = combined.match(pat);
    if (match && match[1]) {
      accountLast4 = match[1].trim();
      break;
    }
  }

  const timestampMs = message.timestamp
    ? Number(message.timestamp)
    : message.date
      ? new Date(message.date).getTime()
      : Date.now();
  const validMs = Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : Date.now();
  const dateIso = new Date(validMs).toISOString();

  const merchant = extractMerchant(combined);
  const matchedAccount = matchAccount(combined, accountLast4, accounts, options.defaultAccountId);
  const isCardMessage = /\b(credit\s*card|cc\s*ending|card\s*(?:xx|ending))\b/i.test(combined);
  const isUpiMessage = /\bupi\b/i.test(combined);

  const paymentMode =
    matchedAccount?.type === 'CREDIT_CARD' || isCardMessage
      ? 'CREDIT_CARD'
      : isUpiMessage
        ? 'UPI'
        : matchedAccount?.type || 'BANK';

  const parsed = {
    kind,
    amount,
    date: dateIso,
    timestampMs: validMs,
    merchant,
    referenceId,
    accountLast4,
    accountId: matchedAccount?.id || null,
    accountName: matchedAccount?.name || '',
    paymentMode,
    isCredit: paymentMode === 'CREDIT_CARD',
    note: `[Auto] ${combined.slice(0, 220)}`,
    ...(kind === 'expense' ? inferCategory(combined) : inferIncomeSource(combined)),
  };

  parsed.idempotencyKey = buildTransactionFingerprint(parsed, message);
  return parsed;
};

const MONTHS_MAP = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const extractMessageDateMs = (text, fallbackMs) => {
  // DD-MMM-YYYY or DD MMM YY (e.g. 04-Dec-2026, 04 Dec 26)
  const dmyAlpha = text.match(/\b(\d{1,2})[-\s]([A-Za-z]{3})[-\s](\d{2,4})\b/);
  if (dmyAlpha) {
    const day = parseInt(dmyAlpha[1], 10);
    const mon = MONTHS_MAP[dmyAlpha[2].toLowerCase()];
    const rawYear = parseInt(dmyAlpha[3], 10);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    if (mon !== undefined && day >= 1 && day <= 31) {
      return new Date(year, mon, day, 12, 0, 0).getTime();
    }
  }
  // YYYY-MM-DD
  const isoMatch = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (isoMatch) {
    const d = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]), 12, 0, 0);
    if (!Number.isNaN(d.getTime())) return d.getTime();
  }
  // DD/MM/YYYY or DD-MM-YY
  const dmyNum = text.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/);
  if (dmyNum) {
    const day = parseInt(dmyNum[1], 10);
    const mon = parseInt(dmyNum[2], 10) - 1;
    const rawYear = parseInt(dmyNum[3], 10);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    if (mon >= 0 && mon <= 11 && day >= 1 && day <= 31) {
      return new Date(year, mon, day, 12, 0, 0).getTime();
    }
  }
  return fallbackMs;
};

// ============ BULK TEXT PARSER (FOR PAST MESSAGE PASTE/SYNC) ============
export const parseBulkMessageText = (rawText, defaultDate = new Date()) => {
  if (!rawText || typeof rawText !== 'string') return [];
  const blocks = rawText
    .split(/\n{2,}|\r\n\r\n/)
    .map((b) => b.trim())
    .filter(Boolean);

  // If single-line separated messages without blank lines, split by newline
  const lines = blocks.length === 1 ? rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : blocks;
  const fallbackMs = (defaultDate instanceof Date ? defaultDate : new Date(defaultDate)).getTime();

  return lines.map((text, idx) => {
    const ts = extractMessageDateMs(text, fallbackMs);
    return {
      id: `bulk_${idx}_${hashString(text)}`,
      body: text,
      date: new Date(ts).toISOString(),
      timestamp: ts,
    };
  });
};

// ============ NATIVE ANDROID PERMISSIONS & BRIDGES ============
export const requestBackgroundAndNotificationPermissions = async () => {
  const result = {
    notificationPermission: true,
    smsPermission: false,
    openedSettings: false,
  };

  if (Platform.OS !== 'android') {
    return result;
  }

  try {
    if (Platform.Version >= 33 && PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS) {
      const notifStatus = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );
      result.notificationPermission = notifStatus === PermissionsAndroid.RESULTS.GRANTED;
    }

    if (PermissionsAndroid.PERMISSIONS.READ_SMS) {
      const smsStatus = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.READ_SMS,
        PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
      ]);
      result.smsPermission =
        smsStatus[PermissionsAndroid.PERMISSIONS.READ_SMS] === PermissionsAndroid.RESULTS.GRANTED;
    }
  } catch (error) {
    console.log('⚠️ Permission request warning:', error?.message || error);
  }

  return result;
};

export const getAutoTrackPermissionStatus = async () => {
  if (Platform.OS !== 'android') {
    return {
      supported: false,
      notificationAccess: false,
      smsAccess: false,
      batteryOptimizationIgnored: false,
    };
  }

  let notificationAccess = false;
  let batteryOptimizationIgnored = false;
  let smsAccess = false;

  try {
    const nativeListener = NativeModules?.KoshNotificationListener;
    if (nativeListener?.isNotificationAccessGranted) {
      notificationAccess = Boolean(await nativeListener.isNotificationAccessGranted());
    }
    if (nativeListener?.isBatteryOptimizationIgnored) {
      batteryOptimizationIgnored = Boolean(await nativeListener.isBatteryOptimizationIgnored());
    }
    if (PermissionsAndroid.PERMISSIONS.READ_SMS) {
      smsAccess = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_SMS);
    }
  } catch {
    // ignore check errors
  }

  return {
    supported: true,
    notificationAccess,
    smsAccess,
    batteryOptimizationIgnored,
  };
};

export const openBackgroundOptimizationSettings = async () => {
  if (Platform.OS !== 'android') return false;
  try {
    const nativeListener = NativeModules?.KoshNotificationListener;
    if (nativeListener?.openBatteryOptimizationSettings) {
      return Boolean(await nativeListener.openBatteryOptimizationSettings());
    }
    await Linking.sendIntent('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS');
    return true;
  } catch {
    try {
      await Linking.openSettings();
      return true;
    } catch {
      return false;
    }
  }
};

export const openNotificationAccessSettings = async () => {
  if (Platform.OS !== 'android') return false;
  try {
    const nativeListener = NativeModules?.KoshNotificationListener;
    if (nativeListener?.openNotificationAccessSettings) {
      return Boolean(await nativeListener.openNotificationAccessSettings());
    }
    await Linking.sendIntent('android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS');
    return true;
  } catch {
    try {
      await Linking.openSettings();
      return true;
    } catch {
      return false;
    }
  }
};

const fetchNativeMessagesInRange = async (startMs, endMs) => {
  const collected = [];

  // 1. Optional native notification listener history module
  try {
    const nativeListener = NativeModules?.KoshNotificationListener;
    if (nativeListener?.getNotificationsInRange) {
      const notifs = await nativeListener.getNotificationsInRange(startMs, endMs);
      if (Array.isArray(notifs)) collected.push(...notifs);
    }
  } catch (e) {
    console.log('⚠️ Native notification history unavailable:', e?.message || e);
  }

  // 2. Optional native Android SMS module
  try {
    const smsModule = NativeModules?.SmsAndroid || NativeModules?.KoshSmsReader;
    if (smsModule?.list) {
      const smsList = await new Promise((resolve) => {
        smsModule.list(
          JSON.stringify({
            box: 'inbox',
            minDate: startMs,
            maxDate: endMs,
            maxCount: 500,
          }),
          () => resolve([]),
          (_count, list) => {
            try {
              const parsed = typeof list === 'string' ? JSON.parse(list) : list;
              resolve(Array.isArray(parsed) ? parsed : []);
            } catch {
              resolve([]);
            }
          }
        );
      });
      collected.push(
        ...smsList.map((sms) => ({
          id: sms._id ? `sms_${sms._id}` : undefined,
          sender: sms.address || '',
          body: sms.body || '',
          timestamp: Number(sms.date) || Date.now(),
        }))
      );
    }
  } catch (e) {
    console.log('⚠️ Native SMS history unavailable:', e?.message || e);
  }

  // 3. Any pending queued notifications captured while offline / headless
  try {
    const userId = auth.currentUser?.uid;
    if (userId) {
      const rawQueue = await AsyncStorage.getItem(`${PENDING_QUEUE_PREFIX}${userId}`);
      if (rawQueue) {
        const queued = JSON.parse(rawQueue);
        if (Array.isArray(queued)) {
          collected.push(
            ...queued.filter((m) => {
              const ts = Number(m.timestamp) || new Date(m.date || 0).getTime();
              return ts >= startMs && ts <= endMs;
            })
          );
        }
      }
    }
  } catch {
    // ignore queue read errors
  }

  return collected;
};

// ============ DEDUPLICATED TRANSACTION RECORDING ============
const isExistingDuplicate = (parsed, existingExpenses = [], existingIncomes = []) => {
  const targetPaise = toPaise(parsed.amount);
  const targetMs = parsed.timestampMs || new Date(parsed.date).getTime();
  const list = parsed.kind === 'expense' ? existingExpenses : existingIncomes;

  return list.some((item) => {
    if (!item) return false;
    if (item.idempotencyKey && item.idempotencyKey === parsed.idempotencyKey) {
      return true;
    }
    const itemPaise = toPaise(item.amount);
    if (itemPaise !== targetPaise) return false;

    if (parsed.referenceId && item.note && String(item.note).includes(parsed.referenceId)) {
      return true;
    }

    // If both messages carry a distinct referenceId or merchant, they are separate transactions
    if (parsed.referenceId && item.note && /\bref\b|\butr\b/i.test(String(item.note))) {
      return false;
    }

    const itemMs = item.date ? new Date(item.date).getTime() : 0;
    if (Math.abs(itemMs - targetMs) > 2 * 60 * 1000) return false;

    if (parsed.merchant && item.note) {
      const noteLower = String(item.note).toLowerCase();
      const merLower = parsed.merchant.toLowerCase();
      if (!noteLower.includes(merLower)) return false;
    }

    return true;
  });
};

let syncMutex = Promise.resolve();
const runSerialized = (fn) => {
  const next = syncMutex.then(fn, fn);
  syncMutex = next.catch(() => {});
  return next;
};

export const processMessagesBatch = (messages = [], options = {}) =>
  runSerialized(async () => {
    const userId = getUserId(options.userId || null);
    const settings = options.settings || (await getAutoTrackSettings(userId));

  if (!Array.isArray(messages) || messages.length === 0) {
    return {
      success: true,
      addedExpenses: 0,
      addedCredits: 0,
      skippedDuplicates: 0,
      ignored: 0,
    };
  }

  const [processedMap, accRes, expRes, incRes] = await Promise.all([
    loadProcessedMap(userId),
    options.accounts ? Promise.resolve({ success: true, accounts: options.accounts }) : getAccounts(),
    options.existingExpenses ? Promise.resolve({ success: true, expenses: options.existingExpenses }) : getExpenses(),
    options.existingIncomes ? Promise.resolve({ success: true, incomes: options.existingIncomes }) : getIncomes(),
  ]);

  const accounts = accRes?.accounts || [];
  const existingExpenses = expRes?.expenses || [];
  const existingIncomes = incRes?.incomes || [];

  let addedExpenses = 0;
  let addedCredits = 0;
  let skippedDuplicates = 0;
  let ignored = 0;
  let latestProcessedMs = settings.lastSyncedAtMs || 0;

  // Sort chronologically so balances & checkpoints advance in order
  const sorted = [...messages].sort((a, b) => {
    const aMs = Number(a?.timestamp) || new Date(a?.date || 0).getTime() || 0;
    const bMs = Number(b?.timestamp) || new Date(b?.date || 0).getTime() || 0;
    return aMs - bMs;
  });

  for (const msg of sorted) {
    const parsed = parseTransactionMessage(msg, accounts, {
      defaultAccountId: settings.defaultAccountId || null,
    });
    if (!parsed) {
      ignored++;
      continue;
    }

    if (parsed.kind === 'expense' && !settings.autoAddExpenses) {
      ignored++;
      continue;
    }
    if (parsed.kind === 'income' && !settings.autoAddCredits) {
      ignored++;
      continue;
    }

    if (processedMap[parsed.idempotencyKey] || isExistingDuplicate(parsed, existingExpenses, existingIncomes)) {
      skippedDuplicates++;
      processedMap[parsed.idempotencyKey] = Date.now();
      continue;
    }

    if (parsed.kind === 'expense') {
      const res = await addExpense({
        amount: parsed.amount,
        categoryId: parsed.categoryId,
        categoryName: parsed.categoryName,
        categoryIcon: parsed.categoryIcon,
        accountId: parsed.accountId,
        accountName: parsed.accountName,
        paymentMode: parsed.paymentMode,
        isCredit: parsed.isCredit,
        date: parsed.date,
        note: parsed.note,
        idempotencyKey: parsed.idempotencyKey,
      });

      if (res?.duplicate) {
        skippedDuplicates++;
        processedMap[parsed.idempotencyKey] = Date.now();
      } else if (res?.success) {
        addedExpenses++;
        processedMap[parsed.idempotencyKey] = Date.now();
        existingExpenses.push({
          id: res.id,
          amount: parsed.amount,
          date: parsed.date,
          note: parsed.note,
          idempotencyKey: parsed.idempotencyKey,
        });
      }
    } else {
      const res = await addIncome({
        amount: parsed.amount,
        source: parsed.source,
        sourceName: parsed.sourceName,
        sourceIcon: parsed.sourceIcon,
        accountId: parsed.accountId,
        accountName: parsed.accountName,
        date: parsed.date,
        note: parsed.note,
        idempotencyKey: parsed.idempotencyKey,
      });

      if (res?.duplicate) {
        skippedDuplicates++;
        processedMap[parsed.idempotencyKey] = Date.now();
      } else if (res?.success) {
        addedCredits++;
        processedMap[parsed.idempotencyKey] = Date.now();
        existingIncomes.push({
          id: res.id,
          amount: parsed.amount,
          date: parsed.date,
          note: parsed.note,
          idempotencyKey: parsed.idempotencyKey,
        });
      }
    }

    if (parsed.timestampMs > latestProcessedMs) {
      latestProcessedMs = parsed.timestampMs;
    }
  }

  await saveProcessedMap(userId, processedMap);

  const syncedAtMs = Math.max(Date.now(), latestProcessedMs);
  await updateAutoTrackSettings(
    {
      lastSyncedAtMs: syncedAtMs,
      lastSyncSummary: {
        addedExpenses,
        addedCredits,
        skippedDuplicates,
        syncedAtMs,
      },
    },
    userId
  );

    return {
      success: true,
      scannedMessages: sorted.length,
      addedExpenses,
      addedCredits,
      skippedDuplicates,
      ignored,
      syncedAtMs,
    };
  });

// ============ LIVE NOTIFICATION HANDLER ============
export const processIncomingNotification = async (notification, options = {}) => {
  try {
    const userId = getUserId(options.userId || null);
    const settings = await getAutoTrackSettings(userId);
    if (!settings.enabled) {
      return { success: true, disabled: true };
    }
    const res = await processMessagesBatch([notification], { ...options, userId, settings });
    if ((res?.addedExpenses || 0) > 0 || (res?.addedCredits || 0) > 0) {
      logUserAction({
        action: 'AUTO_TRACK_LIVE',
        entity: 'auto_track',
        summary: `Live capture: +${res.addedExpenses || 0} exp, +${res.addedCredits || 0} cr`,
        nextState: {
          source: notification?.source || 'notification',
          addedExpenses: res.addedExpenses || 0,
          addedCredits: res.addedCredits || 0,
          skippedDuplicates: res.skippedDuplicates || 0,
        },
        source: 'auto_track',
        explicitUserId: userId,
      });
    }
    return res;
  } catch (error) {
    console.log('❌ Process incoming notification error:', error);
    return { success: false, error: error.message };
  }
};

// ============ RECOVERY SYNC ON APP OPEN / RESUME ============
export const syncMissedMessagesOnResume = async (options = {}) => {
  try {
    const userId = auth.currentUser?.uid || options.userId;
    if (!userId) return { success: true, skipped: true };

    const settings = await getAutoTrackSettings(userId);
    if (!settings.enabled) {
      return { success: true, disabled: true };
    }

    const nowMs = Date.now();
    // If never synced before, default to last 24 hours; otherwise start from last checkpoint
    const startMs = settings.lastSyncedAtMs
      ? Math.max(0, settings.lastSyncedAtMs - 60 * 1000)
      : nowMs - 24 * 60 * 60 * 1000;

    const nativeMessages = await fetchNativeMessagesInRange(startMs, nowMs);
    const result = await processMessagesBatch(nativeMessages, { ...options, userId, settings });

    // Clear pending queue up to nowMs
    try {
      const rawQueue = await AsyncStorage.getItem(`${PENDING_QUEUE_PREFIX}${userId}`);
      if (rawQueue) {
        const remaining = (JSON.parse(rawQueue) || []).filter((m) => {
          const ts = Number(m.timestamp) || new Date(m.date || 0).getTime();
          return ts > nowMs;
        });
        await AsyncStorage.setItem(`${PENDING_QUEUE_PREFIX}${userId}`, JSON.stringify(remaining));
      }
    } catch {
      // ignore
    }

    if ((result?.scannedMessages || 0) > 0 || options.manual) {
      logUserAction({
        action: 'AUTO_TRACK_RESUME_SYNC',
        entity: 'auto_track',
        summary: `Resume sync: scanned ${result?.scannedMessages || 0}, +${result?.addedExpenses || 0} exp, +${result?.addedCredits || 0} cr, ${result?.skippedDuplicates || 0} dupes, ${result?.ignored || 0} ignored`,
        nextState: {
          startMs,
          endMs: nowMs,
          scannedMessages: result?.scannedMessages || 0,
          addedExpenses: result?.addedExpenses || 0,
          addedCredits: result?.addedCredits || 0,
          skippedDuplicates: result?.skippedDuplicates || 0,
          ignored: result?.ignored || 0,
        },
        source: 'auto_track',
        explicitUserId: userId,
      });
    }

    return result;
  } catch (error) {
    console.log('❌ Recovery sync error:', error);
    return { success: false, error: error.message };
  }
};

// ============ PAST DATE RANGE SYNC ============
export const syncMessagesInDateRange = async (startDate, endDate, options = {}) => {
  try {
    const userId = getUserId(options.userId || null);
    const startMs = new Date(startDate).setHours(0, 0, 0, 0);
    const endMs = new Date(endDate).setHours(23, 59, 59, 999);

    if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs > endMs) {
      return { success: false, error: 'Invalid date range selected.' };
    }

    const settings = await getAutoTrackSettings(userId);
    const extraMessages = Array.isArray(options.messages) ? options.messages : [];

    // On Android, ensure READ_SMS is requested when syncing historical range without pasted text
    let smsPermissionMissing = false;
    if (Platform.OS === 'android' && extraMessages.length === 0 && PermissionsAndroid.PERMISSIONS.READ_SMS) {
      const hasSms = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_SMS);
      if (!hasSms) {
        const permRes = await requestBackgroundAndNotificationPermissions();
        smsPermissionMissing = !permRes.smsPermission;
      }
    }

    const nativeMessages = await fetchNativeMessagesInRange(startMs, endMs);
    const inRangeExtras = extraMessages.filter((m) => {
      const ts = Number(m.timestamp) || new Date(m.date || 0).getTime() || startMs;
      return ts >= startMs && ts <= endMs;
    });

    const batchRes = await processMessagesBatch([...nativeMessages, ...inRangeExtras], {
      ...options,
      userId,
      settings: {
        ...settings,
        autoAddExpenses: options.autoAddExpenses ?? settings.autoAddExpenses,
        autoAddCredits: options.autoAddCredits ?? settings.autoAddCredits,
      },
    });
    const finalRes = {
      ...batchRes,
      smsPermissionMissing: smsPermissionMissing && nativeMessages.length === 0,
    };

    logUserAction({
      action: finalRes.smsPermissionMissing ? 'AUTO_TRACK_PERMISSION_MISSING' : 'AUTO_TRACK_RANGE_SYNC',
      entity: 'auto_track',
      summary: finalRes.smsPermissionMissing
        ? 'Date-range sync blocked: READ_SMS permission not granted'
        : `Date-range sync (${extraMessages.length > 0 ? 'paste' : 'device'}): scanned ${finalRes.scannedMessages || 0}, +${finalRes.addedExpenses || 0} exp, +${finalRes.addedCredits || 0} cr, ${finalRes.skippedDuplicates || 0} dupes, ${finalRes.ignored || 0} ignored`,
      nextState: {
        mode: extraMessages.length > 0 ? 'paste' : 'device',
        startMs,
        endMs,
        scannedMessages: finalRes.scannedMessages || 0,
        addedExpenses: finalRes.addedExpenses || 0,
        addedCredits: finalRes.addedCredits || 0,
        skippedDuplicates: finalRes.skippedDuplicates || 0,
        ignored: finalRes.ignored || 0,
        smsPermissionMissing: finalRes.smsPermissionMissing,
      },
      source: 'auto_track',
      explicitUserId: userId,
    });

    return finalRes;
  } catch (error) {
    console.log('❌ Date range sync error:', error);
    return { success: false, error: error.message };
  }
};

// ============ CLEAR AUTO-TRACKED TRANSACTIONS IN DATE RANGE ============
const isAutoTrackedRecord = (item) => {
  if (!item) return false;
  const key = String(item.idempotencyKey || '');
  const note = String(item.note || '');
  return key.startsWith('auto_') || note.startsWith('[Auto]');
};

export const clearAutoTransactionsInRange = (startDate, endDate, options = {}) =>
  runSerialized(async () => {
    try {
      const userId = getUserId(options.userId || null);
      const startMs = new Date(startDate).setHours(0, 0, 0, 0);
      const endMs = new Date(endDate).setHours(23, 59, 59, 999);

      if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs > endMs) {
        return { success: false, error: 'Invalid date range selected.' };
      }

      const [processedMap, expRes, incRes] = await Promise.all([
        loadProcessedMap(userId),
        getExpenses(),
        getIncomes(),
      ]);

      const expensesToDelete = (expRes?.expenses || []).filter((e) => {
        if (!isAutoTrackedRecord(e)) return false;
        const ts = e.date ? new Date(e.date).getTime() : 0;
        return ts >= startMs && ts <= endMs;
      });

      const incomesToDelete = (incRes?.incomes || []).filter((i) => {
        if (!isAutoTrackedRecord(i)) return false;
        const ts = i.date ? new Date(i.date).getTime() : 0;
        return ts >= startMs && ts <= endMs;
      });

      let deletedExpenses = 0;
      let deletedCredits = 0;

      for (const exp of expensesToDelete) {
        const res = await deleteExpense(exp.id, exp);
        if (res?.success) {
          deletedExpenses++;
          if (exp.idempotencyKey) {
            delete processedMap[exp.idempotencyKey];
            forgetIdempotencyKey(exp.idempotencyKey);
          }
        }
      }

      for (const inc of incomesToDelete) {
        const res = await deleteIncome(inc.id, inc);
        if (res?.success) {
          deletedCredits++;
          if (inc.idempotencyKey) {
            delete processedMap[inc.idempotencyKey];
            forgetIdempotencyKey(inc.idempotencyKey);
          }
        }
      }

      // Prune any stale processedMap keys whose transactions no longer exist in DB
      // (e.g., deleted manually from Transactions list or Firestore)
      const deletedExpIds = new Set(expensesToDelete.map((e) => e.id));
      const deletedIncIds = new Set(incomesToDelete.map((i) => i.id));
      const remainingKeys = new Set([
        ...(expRes?.expenses || [])
          .filter((e) => !deletedExpIds.has(e.id))
          .map((e) => e.idempotencyKey)
          .filter(Boolean),
        ...(incRes?.incomes || [])
          .filter((i) => !deletedIncIds.has(i.id))
          .map((i) => i.idempotencyKey)
          .filter(Boolean),
      ]);
      for (const key of Object.keys(processedMap)) {
        if (!remainingKeys.has(key)) {
          delete processedMap[key];
        }
      }
      clearIdempotencyLocks();

      await saveProcessedMap(userId, processedMap);

      logUserAction({
        action: 'AUTO_TRACK_CLEAR',
        entity: 'auto_track',
        summary: `Cleared ${deletedExpenses} auto expense(s) and ${deletedCredits} auto credit(s) in range`,
        nextState: {
          startMs,
          endMs,
          deletedExpenses,
          deletedCredits,
        },
        source: 'auto_track',
        explicitUserId: userId,
      });

      return {
        success: true,
        deletedExpenses,
        deletedCredits,
      };
    } catch (error) {
      console.log('❌ Clear auto transactions error:', error);
      return { success: false, error: error.message };
    }
  });

// ============ LIVE LISTENER LIFECYCLE ============
let activeListenerSubscription = null;

export const startContinuousBackgroundListener = async () => {
  if (Platform.OS !== 'android') return { active: false };
  try {
    const userId = auth.currentUser?.uid;
    if (userId) {
      const settings = await getAutoTrackSettings(userId);
      if (!settings.enabled) {
        return { active: false };
      }
    }

    if (!activeListenerSubscription && DeviceEventEmitter?.addListener) {
      activeListenerSubscription = DeviceEventEmitter.addListener(
        'KoshAutoTrackNotification',
        (event) => {
          if (event) {
            processIncomingNotification(event);
          }
        }
      );
    }

    const listenerModule = NativeModules?.KoshNotificationListener;
    if (listenerModule?.startListening) {
      await listenerModule.startListening();
      return { active: true };
    }
  } catch (error) {
    console.log('⚠️ Background listener start skipped:', error?.message || error);
  }
  return { active: Boolean(activeListenerSubscription) };
};

export const stopContinuousBackgroundListener = async () => {
  try {
    if (activeListenerSubscription?.remove) {
      activeListenerSubscription.remove();
      activeListenerSubscription = null;
    }
    const listenerModule = NativeModules?.KoshNotificationListener;
    if (listenerModule?.stopListening) {
      await listenerModule.stopListening();
    }
  } catch {
    // ignore
  }
};
