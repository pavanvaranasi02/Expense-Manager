import AsyncStorage from '@react-native-async-storage/async-storage';
import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { Platform } from 'react-native';
import { auth, db } from '../config/firebase';
import useAuthStore from '../store/useAuthStore';
import { isLocalMode } from './localStorageService';
import { CURRENT_APP_VERSION } from './updateService';

const LOCAL_ERROR_LOGS_PREFIX = 'kosh_error_logs_';
const MAX_LOCAL_ERROR_LOGS = 100;

let activeScreenName = 'AppStart';
let isInitialized = false;
let isPersistingError = false;
let originalConsoleError = null;

export const setActiveScreenName = (screenName) => {
  if (typeof screenName === 'string' && screenName.trim()) {
    activeScreenName = screenName.trim();
  }
};

export const getActiveScreenName = () => activeScreenName;

const serializeErrorMessage = (args = []) => {
  const parts = args.map((arg) => {
    if (arg instanceof Error) return arg.message || arg.name || 'Error';
    if (typeof arg === 'string') return arg;
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  });
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 500);
};

const extractStack = (args = []) => {
  const errObj = args.find((a) => a instanceof Error);
  if (errObj?.stack) return String(errObj.stack).slice(0, 1500);
  return '';
};

const inferOperation = (message = '') => {
  const colonIdx = message.indexOf(':');
  if (colonIdx > 2 && colonIdx <= 60) {
    return message.slice(0, colonIdx).trim();
  }
  return 'runtime_error';
};

export const reportAppIssue = async ({
  screen = activeScreenName,
  operation = 'runtime_error',
  error = null,
  message = '',
  isFatal = false,
  extra = {},
} = {}) => {
  if (isPersistingError) return;
  isPersistingError = true;

  try {
    const uid = auth.currentUser?.uid || useAuthStore.getState().getUserId?.() || null;
    const email = auth.currentUser?.email || useAuthStore.getState().getUserEmail?.() || '';
    const errMsg = message || (error instanceof Error ? error.message : String(error || 'Unknown error'));
    const errStack = error instanceof Error && error.stack ? String(error.stack).slice(0, 1500) : '';

    const entry = {
      timestamp: new Date().toISOString(),
      userId: uid || 'anonymous',
      userEmail: email || 'unknown',
      screen: String(screen || activeScreenName || 'Unknown').slice(0, 80),
      operation: String(operation || 'runtime_error').slice(0, 80),
      message: String(errMsg).slice(0, 500),
      stack: errStack,
      isFatal: Boolean(isFatal),
      appVersion: CURRENT_APP_VERSION,
      platform: `${Platform.OS}-${Platform.Version}`,
      extra: extra && typeof extra === 'object' ? extra : {},
    };

    if (!uid || isLocalMode()) {
      const storageKey = `${LOCAL_ERROR_LOGS_PREFIX}${uid || 'anon'}`;
      const raw = await AsyncStorage.getItem(storageKey);
      const existing = raw ? JSON.parse(raw) : [];
      const updated = [entry, ...(Array.isArray(existing) ? existing : [])].slice(0, MAX_LOCAL_ERROR_LOGS);
      await AsyncStorage.setItem(storageKey, JSON.stringify(updated));
      return;
    }

    await addDoc(collection(db, 'users', uid, 'error_logs'), {
      ...entry,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Never throw from error logger
  } finally {
    isPersistingError = false;
  }
};

export const initErrorLogger = () => {
  if (isInitialized) return;
  isInitialized = true;

  // 1. Preserve normal console.error and append structured diagnostic entry
  originalConsoleError = console.error;
  console.error = (...args) => {
    originalConsoleError?.apply(console, args);

    if (isPersistingError) return;
    const msg = serializeErrorMessage(args);
    if (!msg || msg.includes('error_logs')) return;

    reportAppIssue({
      screen: activeScreenName,
      operation: inferOperation(msg),
      message: msg,
      error: args.find((a) => a instanceof Error) || null,
      isFatal: false,
    });
  };

  // 2. Preserve default global JS error handler and capture uncaught crashes
  const errorUtils = global?.ErrorUtils;
  if (errorUtils?.getGlobalHandler && errorUtils?.setGlobalHandler) {
    const defaultHandler = errorUtils.getGlobalHandler();
    errorUtils.setGlobalHandler((error, isFatal) => {
      reportAppIssue({
        screen: activeScreenName,
        operation: isFatal ? 'fatal_js_crash' : 'uncaught_js_error',
        error,
        message: error?.message || String(error),
        isFatal: Boolean(isFatal),
        extra: { stackSnippet: extractStack([error]).slice(0, 300) },
      });
      if (typeof defaultHandler === 'function') {
        defaultHandler(error, isFatal);
      }
    });
  }
};
