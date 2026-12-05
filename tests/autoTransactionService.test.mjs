import test from 'node:test';
import assert from 'node:assert/strict';
import { mockControl } from './mockEnv.mjs';
import {
  parseTransactionMessage,
  buildTransactionFingerprint,
  parseBulkMessageText,
  getAutoTrackSettings,
  updateAutoTrackSettings,
  processMessagesBatch,
  syncMessagesInDateRange,
} from '../src/services/autoTransactionService.js';
import { LOCAL_COLLECTIONS, saveLocalCollection } from '../src/services/localStorageService.js';
import useStorageStore from '../src/store/useStorageStore.js';

const ACCOUNTS = [
  { id: 'acc_hdfc', name: 'HDFC Savings', bankName: 'HDFC', type: 'BANK', accountNumber: '98761234', balance: 50000, isDefault: true },
  { id: 'acc_cc', name: 'ICICI Coral', bankName: 'ICICI', type: 'CREDIT_CARD', debitCardLast4: '5678', creditLimit: 100000, currentUsage: 0, availableCredit: 100000 },
];

test.describe('Auto Expense & Credit Transaction Service', () => {
  test.beforeEach(async () => {
    mockControl.resetAll();
    useStorageStore.getState().setStorageMode('local');
    await saveLocalCollection('test-user-1', LOCAL_COLLECTIONS.ACCOUNTS, ACCOUNTS);
  });

  test('1. Parses debit/expense and credit/income messages accurately and ignores OTPs', () => {
    const exp = parseTransactionMessage(
      {
        body: 'Rs.450.50 debited from A/c XX1234 at Swiggy via UPI Ref 412345678901',
        timestamp: 1700000000000,
      },
      ACCOUNTS
    );
    assert.equal(exp.kind, 'expense');
    assert.equal(exp.amount, 450.5);
    assert.equal(exp.accountId, 'acc_hdfc');
    assert.equal(exp.categoryId, 'food');
    assert.equal(exp.paymentMode, 'UPI');
    assert.equal(exp.referenceId, '412345678901');

    const inc = parseTransactionMessage(
      {
        body: 'INR 25,000.00 credited to A/c XX1234 Salary Ref 9988776655',
        timestamp: 1700000060000,
      },
      ACCOUNTS
    );
    assert.equal(inc.kind, 'income');
    assert.equal(inc.amount, 25000);
    assert.equal(inc.source, 'salary');
    assert.equal(inc.accountId, 'acc_hdfc');

    const otp = parseTransactionMessage(
      { body: 'Your OTP for Rs.5000 transaction is 123456. Do not share.' },
      ACCOUNTS
    );
    assert.equal(otp, null);
  });

  test('2. Produces identical fingerprint for SMS and app notification with same Ref ID', () => {
    const sms = parseTransactionMessage({
      body: 'Rs.1,200.00 spent on ICICI Card XX5678 at Amazon Ref 7766554433',
      timestamp: 1700000000000,
    }, ACCOUNTS);
    const notif = parseTransactionMessage({
      title: 'ICICI Bank',
      body: 'INR 1200 debited on card ending 5678 at Amazon UPI Ref 7766554433',
      timestamp: 1700000045000,
    }, ACCOUNTS);

    assert.equal(buildTransactionFingerprint(sms), buildTransactionFingerprint(notif));
  });

  test('3. Prevents duplicates across repeated batches and overlapping past date ranges', async () => {
    await updateAutoTrackSettings({
      enabled: true,
      autoAddExpenses: true,
      autoAddCredits: true,
    });

    const msg1 = {
      body: 'Rs.320.00 debited from A/c XX1234 at Zomato Ref 111222333444',
      timestamp: new Date('2026-12-01T10:15:00Z').getTime(),
    };
    const msg2 = {
      body: 'INR 1,500.00 credited to A/c XX1234 Cashback Ref 555666777888',
      timestamp: new Date('2026-12-02T14:00:00Z').getTime(),
    };

    const first = await processMessagesBatch([msg1, msg2], {
      accounts: ACCOUNTS,
      existingExpenses: [],
      existingIncomes: [],
    });
    assert.equal(first.addedExpenses, 1);
    assert.equal(first.addedCredits, 1);
    assert.equal(first.skippedDuplicates, 0);

    // Re-sync overlapping date range with the same messages
    const second = await syncMessagesInDateRange(
      new Date('2026-11-30T00:00:00Z'),
      new Date('2026-12-03T23:59:59Z'),
      {
        messages: [msg1, msg2],
        accounts: ACCOUNTS,
      }
    );
    assert.equal(second.addedExpenses, 0);
    assert.equal(second.addedCredits, 0);
    assert.equal(second.skippedDuplicates, 2);

    const savedSettings = await getAutoTrackSettings();
    assert.ok(savedSettings.lastSyncedAtMs > 0);
  });

  test('4. Parses bulk pasted messages cleanly and preserves embedded dates', () => {
    const bulk = parseBulkMessageText(
      'Rs.199 debited at Netflix on 01-Dec-2026 Ref 11223344\nRs.500 credited Refund on 02/12/2026 Ref 99887766',
      new Date('2026-12-05T12:00:00Z')
    );
    assert.equal(bulk.length, 2);
    assert.equal(new Date(bulk[0].timestamp).getDate(), 1);
    assert.equal(new Date(bulk[1].timestamp).getDate(), 2);
  });

  test('5. Allows two distinct-merchant transactions of same amount within 2 minutes', async () => {
    await updateAutoTrackSettings({
      enabled: true,
      autoAddExpenses: true,
      autoAddCredits: true,
    });

    const t1 = {
      body: 'Rs.20.00 paid at Chai Point via UPI',
      timestamp: new Date('2026-12-03T09:00:00Z').getTime(),
    };
    const t2 = {
      body: 'Rs.20.00 paid at Metro Station via UPI',
      timestamp: new Date('2026-12-03T09:01:00Z').getTime(),
    };

    const res = await processMessagesBatch([t1, t2], {
      accounts: ACCOUNTS,
      existingExpenses: [],
      existingIncomes: [],
    });
    assert.equal(res.addedExpenses, 2);
    assert.equal(res.skippedDuplicates, 0);
  });

  test('6. Parses bank SMS that include available balance suffix without dropping or picking balance', () => {
    const parsed = parseTransactionMessage(
      {
        body: 'Rs.480.00 debited from A/c XX1234 at Swiggy on 05-12-26 Ref 654321987. Avl bal is Rs.42,500.75.',
        timestamp: new Date('2026-12-05T10:00:00Z').getTime(),
      },
      ACCOUNTS
    );
    assert.ok(parsed);
    assert.equal(parsed.kind, 'expense');
    assert.equal(parsed.amount, 480);
    assert.equal(parsed.accountId, 'acc_hdfc');
    assert.equal(parsed.referenceId, '654321987');
  });
});
