import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Animated, AppState, Keyboard, KeyboardAvoidingView, Linking, Modal, PanResponder, Platform, Pressable, ScrollView, SectionList, StatusBar, StyleSheet,
  Image, Text, TextInput, View,
} from 'react-native';

import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Notifications from 'expo-notifications';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { BlurView } from 'expo-blur';
import Svg, { Circle, Path, Text as SvgText } from 'react-native-svg';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import { SafeAreaView } from 'react-native-safe-area-context';
import { categories, colors } from './src/theme';
import { addSavingsContribution, archiveCategory, clearAllUserData, createLocalBackup, deleteCsvImportProfile, deleteRecurringTransaction, deleteSavingsGoal, getAppPreferences, getBudgetSettings, getCategories, getCsvImportProfiles, getExpenses, getRecurringTransactions, getSavingsContributions, getSavingsGoals, importCsvExpenses, initializeDatabase, recordRecurringOccurrence, restoreLocalBackup, saveAppPreferences, saveBudgetSettings, saveCategory, saveCategoryOrder, saveCsvImportProfile, saveExpense, saveRecurringTransaction, saveSavingsGoal, saveSplitExpenses, setExpenseArchived, setExpenseDeleted, updateExpense, validateLocalBackup, type AppPreferences, type BudgetSettings, type CategoryRow, type CsvImportProfileRow, type ExpenseRow, type RecurringTransactionRow, type SavingsContributionRow, type SavingsGoalRow } from './src/database';
import { amountToMinor, budgetCycleFor, compareSpendingPeriods, crossedBudgetThresholds, filteredTotal, getSpendingInsight, inferCsvColumnMapping, mapCsvRows, matchesExpenseSearch, matchesPeriod, parseCsvText, parseQuickEntryLink, recurringMonthlyEquivalent, savingsGoalProgress, type CsvColumnMapping, type CsvDateFormat, type PaymentMethod, type RecurrenceFrequency, type TransactionKind } from './src/domain';
import { chartPalette, createSpendingReport, escapeCsvCell, isValidReportDateRange, spendingReportCsv, spendingReportHtml, type ReportExportOptions, type SpendingReport } from './src/reports';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

type Tab = 'History' | 'Tap' | 'Analytics';
type Filter = 'Today' | 'This Week' | 'This Month' | 'All' | 'Archived';
type SplitPartDraft = { id: string; categoryId: string; amount: string };
type HistorySection = { title: string; data: ExpenseRow[] };
const filters: Filter[] = ['Today', 'This Week', 'This Month', 'All', 'Archived'];
const money = (minor: number, currencyCode = 'LKR') => {
  try {
    return new Intl.NumberFormat(currencyCode === 'LKR' ? 'en-LK' : 'en', {
      style: 'currency', currency: currencyCode, currencyDisplay: 'code',
      minimumFractionDigits: currencyCode === 'LKR' ? 0 : 2, maximumFractionDigits: 2,
    }).format(minor / 100).replace(/\u00a0/g, ' ');
  } catch {
    return `${currencyCode} ${(minor / 100).toLocaleString('en-LK', { maximumFractionDigits: 2 })}`;
  }
};
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const sameDay = (a: Date, b: Date) => dayStart(a).getTime() === dayStart(b).getTime();
const paymentMethodLabel = (method: PaymentMethod) => method === 'bank' ? 'Transfer' : method === 'other' ? 'Other' : `${method[0].toUpperCase()}${method.slice(1)}`;
const paymentMethodColor = (method: PaymentMethod) => method === 'card' ? '#75B6FF' : method === 'cash' ? '#59D394' : method === 'bank' ? '#C09BFF' : colors.muted;
const localISODate = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
function showActionError(title: string, error: unknown, fallback: string) {
  Alert.alert(title, error instanceof Error ? error.message : fallback);
}
function downloadTextFile(contents: string, filename: string, mimeType: string) {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Your browser cannot download this report. Try opening Tracky in a supported browser.');
  }
  const url = URL.createObjectURL(new Blob([contents], { type: mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
type SpendingPeriod = 'Week' | 'Month' | 'Year';
function spendingRange(period: SpendingPeriod, now: Date) {
  let start: Date;
  let end: Date;
  if (period === 'Week') {
    start = dayStart(now);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    end = new Date(start); end.setDate(end.getDate() + 7);
  } else if (period === 'Year') {
    start = new Date(now.getFullYear(), 0, 1);
    end = new Date(now.getFullYear() + 1, 0, 1);
  } else {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
    end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  }
  const tomorrow = dayStart(now); tomorrow.setDate(tomorrow.getDate() + 1);
  const through = new Date(Math.min(end.getTime(), tomorrow.getTime()));
  const elapsedDays = Math.max(1, Math.ceil((through.getTime() - start.getTime()) / 86400000));
  const periodDays = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86400000));
  return { start, end, through, elapsedDays, periodDays };
}
function budgetSpendingRange(now: Date, cycleStartDay: number) {
  const { start, end } = budgetCycleFor(now, cycleStartDay);
  const tomorrow = dayStart(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const through = new Date(Math.min(end.getTime(), tomorrow.getTime()));
  const elapsedDays = Math.max(1, Math.ceil((through.getTime() - start.getTime()) / 86400000));
  const periodDays = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86400000));
  return { start, end, through, elapsedDays, periodDays };
}
function totalForBudgetCycle(items: ExpenseRow[], cycle: { start: Date; end: Date }) {
  return filteredTotal(items.filter(item => {
    const occurredAt = new Date(item.occurred_at);
    return occurredAt >= cycle.start && occurredAt < cycle.end;
  }));
}
const dateLabel = (iso: string) => {
  const date = new Date(iso);
  if (sameDay(date, new Date())) return 'TODAY';
  if (sameDay(date, new Date(Date.now() - 86400000))) return 'YESTERDAY';
  return date.toLocaleDateString('en', { weekday: 'long', month: 'short', day: 'numeric' }).toUpperCase();
};
export default function App() {
  return <SQLiteProvider databaseName="tracky.db" onInit={initializeDatabase}>
    <StatusBar barStyle="light-content" />
    <Tracky />
  </SQLiteProvider>;
}

function Tracky() {
  const db = useSQLiteContext();
  const [tab, setTab] = useState<Tab>('Tap');
  const [categoryList, setCategoryList] = useState<CategoryRow[]>(categories.map((category, sort_order) => ({ ...category, sort_order, is_default: 1, is_active: 1, monthly_budget_minor: null })));
  const [filter, setFilter] = useState<Filter>('This Month');
  const [searchQuery, setSearchQuery] = useState('');
  const [items, setItems] = useState<ExpenseRow[]>([]);
  const [amount, setAmount] = useState('0');
  const [categoryId, setCategoryId] = useState<string>(categories[0].id);
  const [date, setDate] = useState(new Date());
  const [note, setNote] = useState('');
  const [transactionKind, setTransactionKind] = useState<TransactionKind>('expense');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('other');
  const [receiptUri, setReceiptUri] = useState<string | null>(null);
  const [splitEditorVisible, setSplitEditorVisible] = useState(false);
  const [splitParts, setSplitParts] = useState<SplitPartDraft[]>([]);
  const [datePicker, setDatePicker] = useState(false);
  const [monthCursor, setMonthCursor] = useState(new Date());
  const [noteEditing, setNoteEditing] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [budget, setBudget] = useState<BudgetSettings>({ monthlyBudgetMinor: null, cycleStartDay: 1 });
  const [preferences, setPreferences] = useState<AppPreferences>({ currencyCode: 'LKR', languageCode: 'en', startScreen: 'Tap', appLockEnabled: false, onboardingCompleted: false, remindersEnabled: false });
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [appLocked, setAppLocked] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectionSheet, setSelectionSheet] = useState<'currency' | 'language' | null>(null);
  const [guide, setGuide] = useState<'shortcut' | 'backTap' | 'siri' | 'widget' | null>(null);
  const [csvEditor, setCsvEditor] = useState(false);
  const [csvImport, setCsvImport] = useState<{ headers: string[]; rows: string[][] } | null>(null);
  const [csvImportMapping, setCsvImportMapping] = useState<CsvColumnMapping>({ dateColumn: 0, amountColumn: 0 });
  const [csvDateFormat, setCsvDateFormat] = useState<CsvDateFormat>('auto');
  const [csvImportBusy, setCsvImportBusy] = useState(false);
  const [csvProfiles, setCsvProfiles] = useState<CsvImportProfileRow[]>([]);
  const [allCsvProfiles, setAllCsvProfiles] = useState<CsvImportProfileRow[]>([]);
  const [onboardingBudgetDraft, setOnboardingBudgetDraft] = useState('');
  const todayISO = localISODate(new Date());
  const [csvFrom, setCsvFrom] = useState(`${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-01`);
  const [csvTo, setCsvTo] = useState(todayISO);
  const [csvIncludeNotes, setCsvIncludeNotes] = useState(true);
  const [categoryEditor, setCategoryEditor] = useState<CategoryRow | null | undefined>(undefined);
  const [categoryNameDraft, setCategoryNameDraft] = useState('');
  const [categoryEmojiDraft, setCategoryEmojiDraft] = useState('📦');
  const [categoryBudgetDraft, setCategoryBudgetDraft] = useState('');
  const [budgetEditor, setBudgetEditor] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState('');
  const [cycleDraft, setCycleDraft] = useState('1');
  const [recurringTransactions, setRecurringTransactions] = useState<RecurringTransactionRow[]>([]);
  const [savingsGoals, setSavingsGoals] = useState<SavingsGoalRow[]>([]);
  const [goalEditorVisible, setGoalEditorVisible] = useState(false);
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [goalTitleDraft, setGoalTitleDraft] = useState('');
  const [goalTargetDraft, setGoalTargetDraft] = useState('');
  const [goalSavedDraft, setGoalSavedDraft] = useState('0');
  const [goalSaving, setGoalSaving] = useState(false);
  const goalSaveInFlight = useRef(false);
  const [contributionGoal, setContributionGoal] = useState<SavingsGoalRow | null>(null);
  const [contributionEditorVisible, setContributionEditorVisible] = useState(false);
  const [contributionHistoryVisible, setContributionHistoryVisible] = useState(false);
  const [contributionRows, setContributionRows] = useState<SavingsContributionRow[]>([]);
  const [contributionAmountDraft, setContributionAmountDraft] = useState('');
  const [contributionDateDraft, setContributionDateDraft] = useState(new Date());
  const [contributionNoteDraft, setContributionNoteDraft] = useState('');
  const [contributionSaving, setContributionSaving] = useState(false);
  const contributionSaveInFlight = useRef(false);
  const [recurringEditorVisible, setRecurringEditorVisible] = useState(false);
  const [editingRecurringId, setEditingRecurringId] = useState<string | null>(null);
  const [recurringAmountDraft, setRecurringAmountDraft] = useState('');
  const [recurringCategoryDraft, setRecurringCategoryDraft] = useState<string>(categories[0].id);
  const [recurringNoteDraft, setRecurringNoteDraft] = useState('');
  const [recurringFrequencyDraft, setRecurringFrequencyDraft] = useState<RecurrenceFrequency>('monthly');
  const [recurringDateDraft, setRecurringDateDraft] = useState(new Date());
  const [recurringAnchorDayDraft, setRecurringAnchorDayDraft] = useState(new Date().getDate());
  const [recordingRecurringId, setRecordingRecurringId] = useState<string | null>(null);
  const [editingExpense, setEditingExpense] = useState<ExpenseRow | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editCategory, setEditCategory] = useState<string>(categories[0].id);
  const [editNote, setEditNote] = useState('');
  const [editDate, setEditDate] = useState(new Date());
  const [editKind, setEditKind] = useState<TransactionKind>('expense');
  const [editPaymentMethod, setEditPaymentMethod] = useState<PaymentMethod>('other');
  const [editReceiptUri, setEditReceiptUri] = useState<string | null>(null);
  const [datePickerTarget, setDatePickerTarget] = useState<'new' | 'edit' | 'recurring' | 'contribution'>('new');
  const [undoDeleteId, setUndoDeleteId] = useState<string | null>(null);
  const [undoDeleteFilter, setUndoDeleteFilter] = useState<Filter>('All');

  const refresh = useCallback(async (view: Filter = filter) => setItems(await getExpenses(db, view === 'Archived' ? 'archived' : 'active')), [db, filter]);
  const refreshRecurring = useCallback(async () => setRecurringTransactions(await getRecurringTransactions(db)), [db]);
  const refreshSavingsGoals = useCallback(async () => setSavingsGoals(await getSavingsGoals(db)), [db]);
  const refreshCsvProfiles = useCallback(async () => setAllCsvProfiles(await getCsvImportProfiles(db)), [db]);
  useEffect(() => { void refresh(filter).catch(error => showActionError('History unavailable', error, 'Tracky could not load your transactions.')); }, [refresh, filter]);
  useEffect(() => { void refreshRecurring().catch(error => showActionError('Schedules unavailable', error, 'Tracky could not load recurring transactions.')); }, [refreshRecurring]);
  useEffect(() => { void refreshSavingsGoals().catch(error => showActionError('Savings unavailable', error, 'Tracky could not load savings goals.')); }, [refreshSavingsGoals]);
  useEffect(() => { void refreshCsvProfiles().catch(error => showActionError('Import profiles unavailable', error, 'Tracky could not load CSV import profiles.')); }, [refreshCsvProfiles]);
  useEffect(() => {
    void getBudgetSettings(db).then(setBudget).catch(error => showActionError('Budget unavailable', error, 'Tracky could not load your budget settings.'));
  }, [db]);
  useEffect(() => {
    void getAppPreferences(db).then(value => { setPreferences(value); setTab('Tap'); setAppLocked(value.appLockEnabled); setPreferencesReady(true); }).catch(error => {
      showActionError('Settings unavailable', error, 'Tracky could not load your preferences.');
    });
    void getCategories(db).then(value => { setCategoryList(value); if (value.length && !value.some(category => category.id === categoryId)) setCategoryId(value[0].id); }).catch(error => {
      showActionError('Categories unavailable', error, 'Tracky could not load your categories.');
    });
  }, [db]);
  const reminderSyncSequence = React.useRef(0);
  useEffect(() => {
    if (!preferencesReady || Platform.OS === 'web') return;
    const sequence = ++reminderSyncSequence.current;
    const syncReminders = async () => {
      const scheduled = await Notifications.getAllScheduledNotificationsAsync();
      for (const request of scheduled) {
        if (request.content.data?.trackyKind === 'recurring') {
          await Notifications.cancelScheduledNotificationAsync(request.identifier);
        }
      }
      if (sequence !== reminderSyncSequence.current || !preferences.remindersEnabled) return;
      const permission = await Notifications.getPermissionsAsync();
      if (!permission.granted) return;
      let scheduledCount = 0;
      for (const item of recurringTransactions) {
        if (scheduledCount >= 60) break;
        const dueAt = new Date(`${item.next_due_on}T09:00:00`);
        if (Number.isNaN(dueAt.getTime())) continue;
        const overdue = dueAt <= new Date();
        if (overdue) {
          dueAt.setTime(Date.now());
          dueAt.setDate(dueAt.getDate() + 1);
          dueAt.setHours(9, 0, 0, 0);
        }
        await Notifications.scheduleNotificationAsync({
          content: {
            title: `${item.category_name} is ${overdue ? 'overdue' : 'due today'}`,
            body: `${money(item.amount_minor, preferences.currencyCode)}${item.note ? ` · ${item.note}` : ''}. Open Tracky to review and record it.`,
            data: { trackyKind: 'recurring', recurringId: item.id },
          },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: dueAt },
        });
        scheduledCount += 1;
      }
    };
    void syncReminders().catch(error => {
      Alert.alert('Bill reminders unavailable', error instanceof Error ? error.message : 'Tracky could not schedule bill reminders.');
    });
    return () => { reminderSyncSequence.current += 1; };
  }, [preferencesReady, preferences.remindersEnabled, preferences.currencyCode, recurringTransactions]);
  useEffect(() => {
    let active = true;
    const handleUrl = async (url: string) => {
      const link = parseQuickEntryLink(url);
      if (!link) return;
      if ('error' in link) {
        Alert.alert('Quick entry not opened', link.error);
        return;
      }
      try {
        const availableCategories = await getCategories(db);
        if (!active) return;
        if (link.categoryId && !availableCategories.some(category => category.id === link.categoryId)) {
          Alert.alert('Quick entry not opened', 'That category is not available. Choose an active Tracky category and try again.');
          return;
        }
        setCategoryList(availableCategories);
        setAmount(link.amount ?? '0');
        setCategoryId(link.categoryId ?? availableCategories[0]?.id ?? 'food');
        setNote(link.note ?? '');
        setTransactionKind('expense');
        setDate(new Date());
        setTab('Tap');
        setSettingsOpen(false);
      } catch (error) {
        Alert.alert('Quick entry unavailable', error instanceof Error ? error.message : 'Tracky could not prepare a new entry.');
      }
    };
    const subscription = Linking.addEventListener('url', event => { void handleUrl(event.url); });
    void Linking.getInitialURL().then(url => { if (url) return handleUrl(url); }).catch(error => {
      Alert.alert('Quick entry unavailable', error instanceof Error ? error.message : 'Tracky could not read the app link.');
    });
    return () => { active = false; subscription.remove(); };
  }, [db]);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextState => {
      if (nextState === 'background' && preferences.appLockEnabled) setAppLocked(true);
    });
    return () => subscription.remove();
  }, [preferences.appLockEnabled]);

  const amountMinor = amountToMinor(amount);
  const appendDigit = (digit: string) => {
    if (digit === '.' && amount.includes('.')) return;
    setAmount(current => current === '0' && digit !== '.' ? digit : current + digit);
  };
  const backspace = () => setAmount(current => current.length <= 1 ? '0' : current.slice(0, -1));

  const filtered = useMemo(() => filter === 'Archived' ? items : items.filter(item => matchesPeriod(item.occurred_at, filter, new Date())), [items, filter]);
  const searchedItems = useMemo(() => filtered.filter(item => matchesExpenseSearch(item, searchQuery)), [filtered, searchQuery]);
  const total = filteredTotal(searchedItems);
  const budgetCycle = budgetCycleFor(new Date(), budget.cycleStartDay);
  const budgetSpent = totalForBudgetCycle(items, budgetCycle);
  const notifyBudgetThresholds = async (previousSpent: number, nextSpent: number) => {
    if (!preferences.remindersEnabled || Platform.OS === 'web') return;
    for (const threshold of crossedBudgetThresholds(previousSpent, nextSpent, budget.monthlyBudgetMinor)) {
      try {
        await Notifications.scheduleNotificationAsync({
          content: {
            title: threshold === 100 ? 'You reached your budget' : 'You’re nearing your budget',
            body: threshold === 100
              ? `You’ve used 100% of your ${money(budget.monthlyBudgetMinor ?? 0, preferences.currencyCode)} budget this cycle.`
              : `You’ve used 80% of your ${money(budget.monthlyBudgetMinor ?? 0, preferences.currencyCode)} budget this cycle.`,
            data: { trackyKind: 'budget' },
          },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1 },
        });
      } catch (error) {
        Alert.alert('Budget reminder unavailable', error instanceof Error ? error.message : 'Tracky could not show a budget reminder.');
      }
    }
  };
  const groups = useMemo(() => {
    const map = new Map<string, ExpenseRow[]>();
    for (const item of searchedItems) {
      const key = new Date(item.occurred_at).toDateString();
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return [...map.entries()];
  }, [searchedItems]);
  const mappedCsv = useMemo(
    () => csvImport ? mapCsvRows(csvImport.rows, csvImportMapping, csvDateFormat) : { records: [], errors: [] },
    [csvImport, csvImportMapping, csvDateFormat],
  );

  const save = async () => {
    if (amountMinor <= 0) return;
    if (transactionKind !== 'income' && paymentMethod === 'other') {
      Alert.alert('Choose a payment method', 'Select Card, Cash, or Online before saving this transaction.');
      return;
    }
    const countsTowardCurrentCycle = date >= budgetCycle.start && date < budgetCycle.end;
    const budgetDelta = transactionKind === 'expense' ? amountMinor : transactionKind === 'credit' ? -amountMinor : 0;
    const shouldCheckBudgetThreshold = countsTowardCurrentCycle && budgetDelta !== 0;
    try {
      const previousCycleSpend = shouldCheckBudgetThreshold && preferences.remindersEnabled
        ? totalForBudgetCycle(await getExpenses(db, 'active'), budgetCycle)
        : budgetSpent;
      await saveExpense(db, { amountMinor, categoryId: transactionKind === 'income' ? 'other' : categoryId, note: transactionKind === 'income' ? '' : note, occurredAt: date, kind: transactionKind, paymentMethod, receiptUri });
      if (shouldCheckBudgetThreshold) await notifyBudgetThresholds(previousCycleSpend, previousCycleSpend + budgetDelta);
    } catch (error) {
      showActionError('Transaction not saved', error, 'Tracky could not save this transaction. Your entry is still available to retry.');
      return;
    }
    Keyboard.dismiss(); setNoteEditing(false); setAmount('0'); setNote(''); setTransactionKind('expense'); setPaymentMethod('other'); setReceiptUri(null); setDate(new Date());
    setFilter('All');
    setTab('History');
    try {
      await refresh('All');
    } catch (error) {
      showActionError('Transaction saved', error, 'The transaction was saved, but Tracky could not refresh History.');
    }
  };

  const pickReceipt = async (editing: boolean) => {
    if (Platform.OS === 'web') {
      Alert.alert('Receipt attachments require the app', 'Choose receipt photos from the iOS or Android app.');
      return;
    }
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['image/jpeg', 'image/png', 'image/heic', 'image/webp'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets[0]) return;
      const asset = picked.assets[0];
      if (asset.size !== undefined && asset.size > 5_000_000) {
        Alert.alert('Receipt image is too large', 'Choose an image smaller than 5 MB.');
        return;
      }
      const directory = FileSystem.documentDirectory;
      if (!directory) throw new Error('Tracky could not access on-device storage.');
      const receiptsDirectory = `${directory}receipts/`;
      if (!(await FileSystem.getInfoAsync(receiptsDirectory)).exists) {
        await FileSystem.makeDirectoryAsync(receiptsDirectory, { intermediates: true });
      }
      const extension = /\.([a-zA-Z0-9]{1,5})$/.exec(asset.name ?? '')?.[1]?.toLowerCase() ?? 'jpg';
      const target = `${receiptsDirectory}receipt-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.${extension}`;
      await FileSystem.copyAsync({ from: asset.uri, to: target });
      if (editing) setEditReceiptUri(target);
      else setReceiptUri(target);
    } catch (error) {
      Alert.alert('Receipt not attached', error instanceof Error ? error.message : 'Tracky could not copy this image into on-device storage.');
    }
  };

  const openSplitEditor = () => {
    const splitCategories = categoryList.filter(category => category.is_active);
    if (splitCategories.length < 2) {
      Alert.alert('Add another category', 'A split purchase needs at least two active categories.');
      return;
    }
    setSplitParts([
      { id: 'part-1', categoryId, amount: '0' },
      { id: 'part-2', categoryId: splitCategories.find(category => category.id !== categoryId)?.id ?? splitCategories[1].id, amount: '0' },
    ]);
    setSplitEditorVisible(true);
  };

  const updateSplitPart = (id: string, values: Partial<SplitPartDraft>) => {
    setSplitParts(current => current.map(part => part.id === id ? { ...part, ...values } : part));
  };

  const addSplitPart = () => {
    if (splitParts.length >= 10) return;
    const category = categoryList.find(item => !splitParts.some(part => part.categoryId === item.id));
    setSplitParts(current => [...current, {
      id: `part-${Date.now()}`,
      categoryId: category?.id ?? categoryList[0]?.id ?? 'other',
      amount: '0',
    }]);
  };

  const removeSplitPart = (id: string) => {
    if (splitParts.length <= 2) return;
    setSplitParts(current => current.filter(part => part.id !== id));
  };

  const commitSplit = async () => {
    const parts = splitParts.map(part => ({ categoryId: part.categoryId, amountMinor: amountToMinor(part.amount) }));
    if (parts.some((part, index) => !/^\d+(?:\.\d{1,2})?$/.test(splitParts[index].amount.trim()) || !Number.isSafeInteger(part.amountMinor) || part.amountMinor <= 0)) {
      Alert.alert('Check split amounts', 'Enter a positive amount with up to two decimal places for each category.');
      return;
    }
    const allocated = parts.reduce((sum, part) => sum + part.amountMinor, 0);
    if (!Number.isSafeInteger(allocated) || allocated !== amountMinor) {
      Alert.alert('Split must match the total', `The category amounts must add up to ${money(amountMinor, preferences.currencyCode)}.`);
      return;
    }
    try {
      const countsTowardCurrentCycle = date >= budgetCycle.start && date < budgetCycle.end;
      const previousCycleSpend = countsTowardCurrentCycle && preferences.remindersEnabled
        ? totalForBudgetCycle(await getExpenses(db, 'active'), budgetCycle)
        : budgetSpent;
      await saveSplitExpenses(db, { parts, totalAmountMinor: amountMinor, note, occurredAt: date, paymentMethod, receiptUri });
      if (countsTowardCurrentCycle) await notifyBudgetThresholds(previousCycleSpend, previousCycleSpend + amountMinor);
    } catch (error) {
      Alert.alert('Split purchase not saved', error instanceof Error ? error.message : 'Tracky could not save the split purchase.');
      return;
    }
    setSplitEditorVisible(false);
    setAmount('0'); setNote(''); setReceiptUri(null); setTransactionKind('expense'); setDate(new Date());
    setFilter('All');
    setTab('History');
    try {
      await refresh('All');
    } catch (error) {
      showActionError('Split purchase saved', error, 'The split purchase was saved, but Tracky could not refresh History.');
    }
  };

  const openEdit = (item: ExpenseRow) => {
    setEditingExpense(item);
    setEditAmount(String(item.amount_minor / 100));
    setEditCategory(item.category_id);
    setEditNote(item.note ?? '');
    setEditDate(new Date(item.occurred_at));
    setEditKind(item.kind);
    setEditPaymentMethod(item.payment_method);
    setEditReceiptUri(item.receipt_uri);
  };

  const commitEdit = async () => {
    if (!editingExpense) return;
    const amountMinor = amountToMinor(editAmount);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      Alert.alert('Check the amount', 'Enter an amount greater than zero.');
      return;
    }
    try {
      await updateExpense(db, editingExpense.id, {
        amountMinor, categoryId: editKind === 'income' ? 'other' : editCategory, note: editKind === 'income' ? '' : editNote,
        occurredAt: editDate, kind: editKind, paymentMethod: editKind === 'income' ? 'other' : editPaymentMethod, receiptUri: editReceiptUri,
      });
    } catch (error) {
      showActionError('Transaction not updated', error, 'Tracky could not update this transaction.');
      return;
    }
    setEditingExpense(null);
    try {
      await refresh(filter);
    } catch (error) {
      showActionError('Transaction updated', error, 'The transaction was updated, but Tracky could not refresh History.');
    }
  };

  const deleteExpense = (item: ExpenseRow) => {
    Alert.alert('Delete transaction?', 'You can undo this from the message at the bottom of the screen.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => {
        void (async () => {
          try {
            await setExpenseDeleted(db, item.id, true);
          } catch (error) {
            showActionError('Transaction not deleted', error, 'Tracky could not delete this transaction.');
            return;
          }
          setUndoDeleteFilter(filter);
          setUndoDeleteId(item.id);
          setTimeout(() => setUndoDeleteId(current => current === item.id ? null : current), 6000);
          try {
            await refresh(filter);
          } catch (error) {
            showActionError('Transaction deleted', error, 'The transaction was deleted, but Tracky could not refresh History.');
          }
        })();
      } },
    ]);
  };

  const undoDelete = async () => {
    if (!undoDeleteId) return;
    const returnFilter = undoDeleteFilter;
    try {
      await setExpenseDeleted(db, undoDeleteId, false);
    } catch (error) {
      showActionError('Could not undo deletion', error, 'Tracky could not restore this transaction.');
      return;
    }
    setUndoDeleteId(null);
    setFilter(returnFilter);
    try {
      await refresh(returnFilter);
    } catch (error) {
      showActionError('Transaction restored', error, 'The transaction was restored, but Tracky could not refresh History.');
    }
  };

  const archiveExpense = async (item: ExpenseRow) => {
    try {
      await setExpenseArchived(db, item.id, true);
    } catch (error) {
      showActionError('Transaction not archived', error, 'Tracky could not archive this transaction.');
      return;
    }
    setEditingExpense(null);
    try {
      await refresh(filter);
    } catch (error) {
      showActionError('Transaction archived', error, 'The transaction was archived, but Tracky could not refresh History.');
    }
  };

  const restoreExpense = async (item: ExpenseRow) => {
    try {
      await setExpenseArchived(db, item.id, false);
    } catch (error) {
      showActionError('Transaction not restored', error, 'Tracky could not restore this transaction.');
      return;
    }
    try {
      await refresh('Archived');
    } catch (error) {
      showActionError('Transaction restored', error, 'The transaction was restored, but Tracky could not refresh Archived.');
    }
  };

  const openBudgetEditor = () => {
    setBudgetDraft(budget.monthlyBudgetMinor === null ? '' : String(budget.monthlyBudgetMinor / 100));
    setCycleDraft(String(budget.cycleStartDay));
    setBudgetEditor(true);
  };

  const updatePreferences = async (next: AppPreferences) => {
    await saveAppPreferences(db, next);
    setPreferences(next);
    setSelectionSheet(null);
  };

  const finishFirstRunSetup = async (skipBudget = false) => {
    const monthlyBudgetMinor = skipBudget || onboardingBudgetDraft.trim() === ''
      ? null
      : amountToMinor(onboardingBudgetDraft);
    if (monthlyBudgetMinor !== null && (!Number.isSafeInteger(monthlyBudgetMinor) || monthlyBudgetMinor <= 0)) {
      Alert.alert('Check the budget amount', 'Enter a budget greater than zero, or choose Set up later.');
      return;
    }
    try {
      await saveBudgetSettings(db, { monthlyBudgetMinor, cycleStartDay: 1 });
      const nextPreferences = { ...preferences, onboardingCompleted: true };
      await saveAppPreferences(db, nextPreferences);
      setBudget({ monthlyBudgetMinor, cycleStartDay: 1 });
      setPreferences(nextPreferences);
      setTab('Tap');
    } catch (error) {
      Alert.alert('Setup not saved', error instanceof Error ? error.message : 'Tracky could not save your setup. Please try again.');
    }
  };

  const toggleReminders = async () => {
    if (preferences.remindersEnabled) {
      try {
        await updatePreferences({ ...preferences, remindersEnabled: false });
      } catch (error) {
        Alert.alert('Could not turn off reminders', error instanceof Error ? error.message : 'Tracky could not update reminder settings.');
      }
      return;
    }
    if (Platform.OS === 'web') {
      Alert.alert('Reminders require the app', 'Local reminders are available in the iOS or Android app.');
      return;
    }
    try {
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('tracky-reminders', {
          name: 'Tracky reminders',
          importance: Notifications.AndroidImportance.DEFAULT,
        });
      }
      const current = await Notifications.getPermissionsAsync();
      const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Notifications not enabled', 'Allow notifications in your device settings to receive budget and bill reminders.');
        return;
      }
      await updatePreferences({ ...preferences, remindersEnabled: true });
    } catch (error) {
      Alert.alert('Could not enable reminders', error instanceof Error ? error.message : 'Tracky could not request notification access.');
    }
  };

  const authenticateDevice = async (promptMessage: string) => {
    try {
      const result = await LocalAuthentication.authenticateAsync({ promptMessage, fallbackLabel: 'Use Passcode', disableDeviceFallback: false });
      return result.success;
    } catch {
      Alert.alert('Device authentication unavailable', 'Use your device passcode or try again on a supported development build.');
      return false;
    }
  };

  const toggleAppLock = async () => {
    setLockBusy(true);
    try {
      if (!preferences.appLockEnabled) {
        const hasHardware = await LocalAuthentication.hasHardwareAsync();
        const isEnrolled = await LocalAuthentication.isEnrolledAsync();
        if (!hasHardware || !isEnrolled) {
          Alert.alert('Set up device security first', 'Enable Face ID, Touch ID, or device biometrics in iPhone Settings, then opt in here. Tracky does not store biometric data.');
          return;
        }
        if (!await authenticateDevice('Enable Tracky app lock')) return;
        await updatePreferences({ ...preferences, appLockEnabled: true });
        setAppLocked(false);
      } else {
        if (!await authenticateDevice('Turn off Tracky app lock')) return;
        await updatePreferences({ ...preferences, appLockEnabled: false });
        setAppLocked(false);
      }
    } catch (error) {
      showActionError('App lock not updated', error, 'Tracky could not update the app lock setting.');
    } finally { setLockBusy(false); }
  };

  const unlockTracky = async () => {
    setLockBusy(true);
    try { if (await authenticateDevice('Unlock Tracky')) setAppLocked(false); }
    finally { setLockBusy(false); }
  };

  const shareFile = async (uri: string, mimeType: string, title: string) => {
    if (!await Sharing.isAvailableAsync()) { Alert.alert('Sharing unavailable', 'File sharing is not available on this device.'); return; }
    await Sharing.shareAsync(uri, { mimeType, dialogTitle: title });
  };

  const exportCsv = async () => {
    const validDate = (value: string) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false; const date = new Date(`${value}T00:00:00Z`); return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value; };
    if (!validDate(csvFrom) || !validDate(csvTo) || csvFrom > csvTo) { Alert.alert('Check the date range', 'Use valid dates in YYYY-MM-DD format, with From on or before To.'); return; }
    try {
      const allActive = await getExpenses(db, 'active');
      const selected = allActive.filter(item => { const day = localISODate(new Date(item.occurred_at)); return day >= csvFrom && day <= csvTo; });
      if (selected.length === 0) { Alert.alert('No transactions in this range', `There are no active transactions from ${csvFrom} through ${csvTo}. Change the dates and try again.`); return; }
      const headers = ['Date', 'Time', 'Category', ...(csvIncludeNotes ? ['Note'] : []), 'Amount', 'Currency', 'Type', 'Payment method'];
      const rows = [headers, ...selected.map(item => [
        localISODate(new Date(item.occurred_at)),
        new Date(item.occurred_at).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' }),
        item.kind === 'income' ? 'Income' : item.category_name, ...(csvIncludeNotes ? [item.note ?? ''] : []), (item.amount_minor / 100).toFixed(2), preferences.currencyCode, item.kind,
        item.kind === 'income' ? '' : paymentMethodLabel(item.payment_method),
      ])];
      const csv = `\uFEFF${rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n')}`;
      const cacheDirectory = FileSystem.cacheDirectory;
      if (!cacheDirectory) throw new Error('Tracky could not access temporary storage. Check available storage and try again.');
      const filename = `tracky-expenses-${csvFrom}-to-${csvTo}.csv`;
      const uri = `${cacheDirectory}${filename}`;
      await FileSystem.writeAsStringAsync(uri, csv, { encoding: FileSystem.EncodingType.UTF8 });
      if (!await Sharing.isAvailableAsync()) throw new Error('The iPhone share sheet is unavailable. Reopen Tracky and try again.');
      await Sharing.shareAsync(uri, { mimeType: 'text/csv', dialogTitle: 'Export Tracky transactions', UTI: 'public.comma-separated-values-text' });
      setCsvEditor(false);
      Alert.alert('CSV ready', `${selected.length} transaction${selected.length === 1 ? '' : 's'} exported. In the share sheet, choose Save to Files to keep a copy.`);
    } catch (error) {
      Alert.alert('CSV export failed', error instanceof Error ? error.message : 'Tracky could not create or share the CSV file. Please try again.');
    }
  };

  const exportBackup = () => {
    Alert.alert('Sensitive backup file', 'This JSON backup includes transaction details and notes and is not encrypted. Save or share it only to a location you trust.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Continue', onPress: () => { void (async () => {
        try {
          const backup = await createLocalBackup(db);
          const uri = `${FileSystem.cacheDirectory}tracky-backup-${new Date().toISOString().slice(0, 10)}.json`;
          await FileSystem.writeAsStringAsync(uri, JSON.stringify(backup, null, 2), { encoding: FileSystem.EncodingType.UTF8 });
          await shareFile(uri, 'application/json', 'Save Tracky local backup');
        } catch (error) {
          Alert.alert('Backup export failed', error instanceof Error ? error.message : 'Tracky could not create or share the backup file.');
        }
      })(); } },
    ]);
  };

  const openCsvImport = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'application/csv', 'application/vnd.ms-excel', 'text/plain'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets[0]) return;
      const parsed = parseCsvText(await FileSystem.readAsStringAsync(picked.assets[0].uri));
      const profiles = await getCsvImportProfiles(db, parsed.headers);
      setCsvImport(parsed);
      setCsvProfiles(profiles);
      setCsvImportMapping(inferCsvColumnMapping(parsed.headers));
      setCsvDateFormat('auto');
    } catch (error) {
      Alert.alert('CSV not opened', error instanceof Error ? error.message : 'Tracky could not read this CSV. Check the file and try again.');
    }
  };

  const saveCurrentCsvProfile = async (name: string, mapping: CsvColumnMapping, dateFormat: CsvDateFormat) => {
    if (!csvImport) return;
    try {
      await saveCsvImportProfile(db, { name, headers: csvImport.headers, mapping, dateFormat });
    } catch (error) {
      Alert.alert('Profile not saved', error instanceof Error ? error.message : 'Tracky could not save this CSV import profile.');
      return;
    }
    try {
      setCsvProfiles(await getCsvImportProfiles(db, csvImport.headers));
      await refreshCsvProfiles();
    } catch (error) {
      showActionError('Import profile saved', error, 'The profile was saved, but Tracky could not refresh the profile list.');
      return;
    }
    Alert.alert('Import profile saved', 'Tracky will offer this mapping again for matching CSV headers.');
  };

  const removeCsvProfile = (profile: CsvImportProfileRow) => Alert.alert(
    'Delete CSV profile?',
    `${profile.name} will be removed. Existing transactions will not change.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => {
        void (async () => {
          try {
            await deleteCsvImportProfile(db, profile.id);
          } catch (error) {
            showActionError('Profile not deleted', error, 'Tracky could not delete this import profile.');
            return;
          }
          try {
            await refreshCsvProfiles();
          } catch (error) {
            showActionError('Profile deleted', error, 'The profile was deleted, but Tracky could not refresh the list.');
          }
        })();
      } },
    ],
  );

  const commitCsvImport = async () => {
    if (csvImportBusy) return;
    if (mappedCsv.records.length === 0) {
      Alert.alert('No valid transactions', 'Check the selected columns and date format. Tracky needs a valid date and amount for each imported row.');
      return;
    }
    setCsvImportBusy(true);
    let importedCount = 0;
    let details = '';
    try {
      const previousCycleSpend = preferences.remindersEnabled
        ? totalForBudgetCycle(await getExpenses(db, 'active'), budgetCycle)
        : budgetSpent;
      const result = await importCsvExpenses(db, mappedCsv.records);
      importedCount = result.imported;
      const importedDelta = result.addedRecords.reduce((sum, record) => {
        return record.occurredAt >= budgetCycle.start && record.occurredAt < budgetCycle.end
          ? sum + (record.kind === 'expense' ? record.amountMinor : record.kind === 'credit' ? -record.amountMinor : 0)
          : sum;
      }, 0);
      if (importedDelta > 0) await notifyBudgetThresholds(previousCycleSpend, previousCycleSpend + importedDelta);
      details = [
        `${result.imported} imported`,
        `${result.duplicates} duplicate${result.duplicates === 1 ? '' : 's'} skipped`,
        mappedCsv.errors.length ? `${mappedCsv.errors.length} invalid row${mappedCsv.errors.length === 1 ? '' : 's'} skipped` : '',
        result.unmatchedCategories.length ? `${result.unmatchedCategories.length} unmatched categor${result.unmatchedCategories.length === 1 ? 'y' : 'ies'} assigned to Other` : '',
      ].filter(Boolean).join(' · ');
    } catch (error) {
      Alert.alert('Import failed', error instanceof Error ? error.message : 'Tracky could not import these transactions. Your existing transactions were not replaced.');
      setCsvImportBusy(false);
      return;
    }
    setFilter('All');
    setCsvImport(null);
    try {
      setItems(await getExpenses(db, 'active'));
      Alert.alert('Import complete', details);
    } catch (error) {
      showActionError('Import completed', error, `${importedCount} transaction(s) were imported, but Tracky could not refresh History.`);
    } finally {
      setCsvImportBusy(false);
    }
  };

  const exportSpendingCsv = async (report: SpendingReport, options: ReportExportOptions) => {
    try {
      const filename = `tracky-${report.period.toLowerCase()}-summary-${report.from}-to-${report.through}.csv`;
      const csv = spendingReportCsv(report, options);
      if (Platform.OS === 'web') {
        downloadTextFile(csv, filename, 'text/csv;charset=utf-8');
        return;
      }
      const cacheDirectory = FileSystem.cacheDirectory;
      if (!cacheDirectory) throw new Error('Tracky could not access temporary storage. Check available storage and try again.');
      const uri = `${cacheDirectory}${filename}`;
      await FileSystem.writeAsStringAsync(uri, csv, { encoding: FileSystem.EncodingType.UTF8 });
      if (!await Sharing.isAvailableAsync()) throw new Error('File sharing is not available on this device. Try exporting again from a supported device.');
      await Sharing.shareAsync(uri, { mimeType: 'text/csv', dialogTitle: 'Share Tracky spending summary', UTI: 'public.comma-separated-values-text' });
    } catch (error) { Alert.alert('CSV export failed', error instanceof Error ? error.message : 'Tracky could not create the summary file.'); }
  };

  const exportSpendingPdf = async (report: SpendingReport, options: ReportExportOptions) => {
    try {
      const html = spendingReportHtml(report, options);
      if (Platform.OS === 'web') { await Print.printAsync({ html }); return; }
      const file = await Print.printToFileAsync({ html });
      if (!await Sharing.isAvailableAsync()) throw new Error('File sharing is not available on this device. Try exporting again from a supported device.');
      await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', dialogTitle: 'Share Tracky spending report', UTI: 'com.adobe.pdf' });
    } catch (error) { Alert.alert('PDF export failed', error instanceof Error ? error.message : 'Tracky could not create the PDF report.'); }
  };

  const importBackup = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'text/json'], copyToCacheDirectory: true, multiple: false });
      if (picked.canceled || !picked.assets[0]) return;
      const backup: unknown = JSON.parse(await FileSystem.readAsStringAsync(picked.assets[0].uri));
      validateLocalBackup(backup);
      Alert.alert('Restore this backup?', 'This replaces Tracky’s current transactions, categories, budgets, and preferences with the selected local file. Device lock settings stay on this device.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Restore', style: 'destructive', onPress: () => { void (async () => {
          try {
            await restoreLocalBackup(db, backup);
          } catch (error) {
            showActionError('Backup not restored', error, 'Tracky could not restore this backup. Your current data was not changed.');
            return;
          }
          let restoredCategories: CategoryRow[];
          let restoredItems: ExpenseRow[];
          let restoredBudget: BudgetSettings;
          let restoredPreferences: AppPreferences;
          let restoredRecurring: RecurringTransactionRow[];
          let restoredGoals: SavingsGoalRow[];
          try {
            [restoredCategories, restoredItems, restoredBudget, restoredPreferences, restoredRecurring, restoredGoals] = await Promise.all([getCategories(db), getExpenses(db), getBudgetSettings(db), getAppPreferences(db), getRecurringTransactions(db), getSavingsGoals(db)]);
          } catch (error) {
            showActionError('Backup restored', error, 'Your backup was restored, but Tracky could not refresh the screen. Reopen the app to load the restored data.');
            return;
          }
          setCategoryList(restoredCategories); setItems(restoredItems); setBudget(restoredBudget); setPreferences(restoredPreferences); setRecurringTransactions(restoredRecurring); setSavingsGoals(restoredGoals); setTab('Tap'); setFilter('This Month'); setPreferencesReady(true);
          setCategoryId(restoredCategories[0]?.id ?? 'food');
          Alert.alert('Backup restored', 'Your local Tracky data was restored successfully.');
        })(); } },
      ]);
    } catch (error) {
      Alert.alert('Backup not restored', error instanceof Error ? error.message : 'This file could not be read. Your current data was not changed.');
    }
  };

  const clearData = () => Alert.alert('Clear all Tracky data?', 'This removes transactions, custom categories, savings goals, budgets, and preferences from this device. Default categories and settings will be restored.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Clear all data', style: 'destructive', onPress: () => { void (async () => {
      try {
        await clearAllUserData(db);
      } catch (error) {
        showActionError('Could not clear data', error, 'Tracky could not clear its local data.');
        return;
      }
      let nextCategories: CategoryRow[];
      let nextPreferences: AppPreferences;
      let nextBudget: BudgetSettings;
      try {
        [nextCategories, nextPreferences, nextBudget] = await Promise.all([getCategories(db), getAppPreferences(db), getBudgetSettings(db)]);
      } catch (error) {
        showActionError('Tracky data cleared', error, 'Your data was cleared, but Tracky could not refresh the screen. Reopen the app to load the default settings.');
        return;
      }
      setCategoryList(nextCategories); setPreferences(nextPreferences); setBudget(nextBudget); setItems([]); setRecurringTransactions([]); setSavingsGoals([]); setFilter('This Month'); setTab('Tap'); setCategoryId('food'); setAmount('0'); setNote(''); setTransactionKind('expense'); setPaymentMethod('other'); setReceiptUri(null); setSettingsOpen(false);
      Alert.alert('Tracky data cleared', 'Your default categories and local settings are ready.');
    })(); } },
  ]);

  const refreshCategories = async () => setCategoryList(await getCategories(db));
  const openCategoryEditor = (category?: CategoryRow) => {
    setCategoryNameDraft(category?.name ?? '');
    setCategoryEmojiDraft(category?.emoji ?? '📦');
    setCategoryBudgetDraft(category?.monthly_budget_minor == null ? '' : String(category.monthly_budget_minor / 100));
    setCategoryEditor(category ?? null);
  };
  const commitCategory = async () => {
    if (!categoryNameDraft.trim()) { Alert.alert('Add a category name', 'Enter a name before saving.'); return; }
    if (categoryNameDraft.trim().length > 24) { Alert.alert('Category name is too long', 'Use 24 characters or fewer.'); return; }
    const monthlyBudgetMinor = categoryBudgetDraft.trim() ? amountToMinor(categoryBudgetDraft) : null;
    if (monthlyBudgetMinor !== null && (!Number.isSafeInteger(monthlyBudgetMinor) || monthlyBudgetMinor <= 0)) { Alert.alert('Check the budget', 'Enter an amount greater than zero, or leave it blank.'); return; }
    let id: string;
    try {
      id = await saveCategory(db, { id: categoryEditor?.id, name: categoryNameDraft, emoji: categoryEmojiDraft, color: categoryEditor?.color ?? '#202124', monthlyBudgetMinor });
    } catch (error) {
      showActionError('Category not saved', error, 'Tracky could not save this category.');
      return;
    }
    setCategoryId(current => current || id);
    setCategoryEditor(undefined);
    try {
      await refreshCategories();
    } catch (error) {
      showActionError('Category saved', error, 'The category was saved, but Tracky could not refresh the category list.');
      return;
    }
  };
  const removeCategory = (category: CategoryRow) => {
    if (categoryList.length < 2) { Alert.alert('Keep one category', 'Tracky needs at least one active category.'); return; }
    Alert.alert(`Hide ${category.name}?`, 'Existing transactions keep this category. It will no longer appear when adding new expenses.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Hide category', style: 'destructive', onPress: () => { void (async () => {
        try {
          await archiveCategory(db, category.id);
        } catch (error) {
          showActionError('Category not hidden', error, 'Tracky could not hide this category.');
          return;
        }
        if (categoryId === category.id) setCategoryId(categoryList.find(item => item.id !== category.id)?.id ?? 'other');
        try {
          await refreshCategories();
        } catch (error) {
          showActionError('Category hidden', error, 'The category was hidden, but Tracky could not refresh the category list.');
        }
      })(); } },
    ]);
  };
  const reorderCategories = async (from: number, to: number) => {
    if (to < 0 || to >= categoryList.length || from === to) return;
    const next = [...categoryList];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setCategoryList(next);
    try {
      await saveCategoryOrder(db, next.map(category => category.id));
    } catch (error) {
      setCategoryList(categoryList);
      showActionError('Category order not saved', error, 'Tracky could not save the new category order.');
    }
  };

  const openGoalEditor = (goal?: SavingsGoalRow) => {
    setEditingGoalId(goal?.id ?? null);
    setGoalTitleDraft(goal?.title ?? '');
    setGoalTargetDraft(goal ? String(goal.target_minor / 100) : '');
    setGoalSavedDraft(goal ? String(goal.saved_minor / 100) : '0');
    setGoalEditorVisible(true);
  };

  const commitSavingsGoal = async () => {
    if (goalSaveInFlight.current) return;
    const amountPattern = /^\d+(?:\.\d{1,2})?$/;
    if (!amountPattern.test(goalTargetDraft.trim()) || (goalSavedDraft.trim() !== '' && !amountPattern.test(goalSavedDraft.trim()))) {
      Alert.alert('Check the amounts', 'Use positive numbers with up to two decimal places.');
      return;
    }
    const targetMinor = amountToMinor(goalTargetDraft);
    const savedMinor = goalSavedDraft.trim() === '' ? 0 : amountToMinor(goalSavedDraft);
    if (!goalTitleDraft.trim() || goalTitleDraft.trim().length > 40) {
      Alert.alert('Check the goal name', 'Enter a name between 1 and 40 characters.');
      return;
    }
    if (!Number.isSafeInteger(targetMinor) || targetMinor <= 0 || !Number.isSafeInteger(savedMinor) || savedMinor < 0) {
      Alert.alert('Check the amounts', 'Enter a target greater than zero and a saved amount of zero or more.');
      return;
    }
    goalSaveInFlight.current = true;
    setGoalSaving(true);
    try {
      try {
        await saveSavingsGoal(db, { id: editingGoalId ?? undefined, title: goalTitleDraft, targetMinor, savedMinor, deadlineOn: null });
      } catch (error) {
        Alert.alert('Goal not saved', error instanceof Error ? error.message : 'Tracky could not save this savings goal.');
        return;
      }
      setGoalEditorVisible(false);
      await refreshSavingsGoals();
    } catch (error) {
      showActionError('Goal saved', error, 'The goal was saved, but Tracky could not refresh the savings list.');
    } finally {
      goalSaveInFlight.current = false;
      setGoalSaving(false);
    }
  };

  const removeSavingsGoal = (goal: SavingsGoalRow) => Alert.alert(
    'Delete savings goal?',
    `${goal.title} and its progress will be removed. This does not change your transactions.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => {
        void (async () => {
          try {
            await deleteSavingsGoal(db, goal.id);
          } catch (error) {
            showActionError('Goal not deleted', error, 'Tracky could not delete this savings goal.');
            return;
          }
          try {
            await refreshSavingsGoals();
          } catch (error) {
            showActionError('Goal deleted', error, 'The goal was deleted, but Tracky could not refresh the savings list.');
          }
        })();
      } },
    ],
  );

  const openContributionEditor = (goal: SavingsGoalRow) => {
    const today = new Date();
    setContributionGoal(goal);
    setContributionAmountDraft('');
    setContributionDateDraft(today);
    setMonthCursor(today);
    setContributionNoteDraft('');
    setContributionEditorVisible(true);
  };

  const commitContribution = async () => {
    if (!contributionGoal) return;
    if (contributionSaveInFlight.current) return;
    const amountPattern = /^\d+(?:\.\d{1,2})?$/;
    if (!amountPattern.test(contributionAmountDraft.trim())) {
      Alert.alert('Check the contribution amount', 'Enter a positive amount with up to two decimal places.');
      return;
    }
    const amountMinor = amountToMinor(contributionAmountDraft);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      Alert.alert('Check the contribution amount', 'Enter a positive amount with up to two decimal places.');
      return;
    }
    contributionSaveInFlight.current = true;
    setContributionSaving(true);
    try {
      try {
        await addSavingsContribution(db, { goalId: contributionGoal.id, amountMinor, contributedOn: localISODate(contributionDateDraft), note: contributionNoteDraft });
      } catch (error) {
        Alert.alert('Contribution not saved', error instanceof Error ? error.message : 'Tracky could not record this contribution.');
        return;
      }
      setContributionEditorVisible(false);
      await refreshSavingsGoals();
      setContributionRows(await getSavingsContributions(db, contributionGoal.id));
    } catch (error) {
      showActionError('Contribution recorded', error, 'The contribution was recorded, but Tracky could not refresh its history.');
    } finally {
      contributionSaveInFlight.current = false;
      setContributionSaving(false);
    }
  };

  const openContributionHistory = async (goal: SavingsGoalRow) => {
    try {
      setContributionGoal(goal);
      setContributionRows(await getSavingsContributions(db, goal.id));
      setContributionHistoryVisible(true);
    } catch (error) {
      Alert.alert('History unavailable', error instanceof Error ? error.message : 'Tracky could not load contribution history.');
    }
  };

  const commitBudget = async () => {
    const parsedBudget = budgetDraft.trim() === '' ? null : amountToMinor(budgetDraft);
    const parsedCycle = Number.parseInt(cycleDraft, 10);
    if (parsedBudget !== null && (!Number.isSafeInteger(parsedBudget) || parsedBudget <= 0)) {
      Alert.alert('Check the budget amount', 'Enter an amount greater than zero, or leave it blank to clear the budget.');
      return;
    }
    if (!Number.isInteger(parsedCycle) || parsedCycle < 1 || parsedCycle > 31) {
      Alert.alert('Check the cycle day', 'Choose a day from 1 to 31. Shorter months use their final calendar day.');
      return;
    }
    const next = { monthlyBudgetMinor: parsedBudget, cycleStartDay: parsedCycle };
    try {
      await saveBudgetSettings(db, next);
    } catch (error) {
      showActionError('Budget not saved', error, 'Tracky could not save your budget settings.');
      return;
    }
    setBudget(next);
    setBudgetEditor(false);
  };

  const openRecurringEditor = (item?: RecurringTransactionRow) => {
    const nextDueDate = item ? new Date(`${item.next_due_on}T12:00:00`) : new Date();
    setEditingRecurringId(item?.id ?? null);
    setRecurringAmountDraft(item ? String(item.amount_minor / 100) : '');
    setRecurringCategoryDraft(item && categoryList.some(category => category.id === item.category_id) ? item.category_id : categoryList[0]?.id ?? 'food');
    setRecurringNoteDraft(item?.note ?? '');
    setRecurringFrequencyDraft(item?.frequency ?? 'monthly');
    setRecurringDateDraft(nextDueDate);
    setRecurringAnchorDayDraft(item?.anchor_day ?? nextDueDate.getDate());
    setRecurringEditorVisible(true);
  };

  const commitRecurring = async () => {
    const amountMinor = amountToMinor(recurringAmountDraft);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      Alert.alert('Check the amount', 'Enter a recurring amount greater than zero.');
      return;
    }
    if (!categoryList.some(category => category.id === recurringCategoryDraft)) {
      Alert.alert('Choose a category', 'Select an active category for this recurring transaction.');
      return;
    }
    if (recurringNoteDraft.length > 140) {
      Alert.alert('Note is too long', 'Use 140 characters or fewer.');
      return;
    }
    try {
      await saveRecurringTransaction(db, {
        id: editingRecurringId ?? undefined,
        amountMinor,
        categoryId: recurringCategoryDraft,
        note: recurringNoteDraft,
        frequency: recurringFrequencyDraft,
        nextDueOn: localISODate(recurringDateDraft),
        anchorDay: recurringAnchorDayDraft,
      });
    } catch (error) {
      showActionError('Schedule not saved', error, 'Tracky could not save this recurring transaction.');
      return;
    }
    setRecurringEditorVisible(false);
    try {
      await refreshRecurring();
    } catch (error) {
      showActionError('Schedule saved', error, 'The recurring transaction was saved, but Tracky could not refresh schedules.');
      return;
    }
  };

  const recordRecurring = async (item: RecurringTransactionRow) => {
    if (recordingRecurringId) return;
    setRecordingRecurringId(item.id);
    try {
      await recordRecurringOccurrence(db, item.id);
      const [nextRecurring, nextItems] = await Promise.all([
        getRecurringTransactions(db),
        getExpenses(db, filter === 'Archived' ? 'archived' : 'active'),
      ]);
      setRecurringTransactions(nextRecurring);
      setItems(nextItems);
      Alert.alert('Recurring expense recorded', `${item.category_name} was added to History. The next date is ${nextRecurring.find(rule => rule.id === item.id)?.next_due_on ?? 'updated'}.`);
    } catch (error) {
      Alert.alert('Could not record expense', error instanceof Error ? error.message : 'Tracky could not record this recurring expense.');
    } finally {
      setRecordingRecurringId(null);
    }
  };

  const removeRecurring = (item: RecurringTransactionRow) => Alert.alert(
    'Stop this recurring transaction?',
    'This removes the schedule. Previously recorded expenses will remain in History.',
    [
      { text: 'Keep schedule', style: 'cancel' },
      { text: 'Stop schedule', style: 'destructive', onPress: () => { void (async () => {
        try {
          await deleteRecurringTransaction(db, item.id);
        } catch (error) {
          showActionError('Schedule not removed', error, 'Tracky could not remove this schedule.');
          return;
        }
        try {
          await refreshRecurring();
        } catch (error) {
          showActionError('Schedule removed', error, 'The schedule was removed, but Tracky could not refresh the schedule list.');
        }
      })(); } },
    ],
  );

  return <SafeAreaView style={s.safe}>
    <KeyboardAvoidingView style={s.keyboardFrame} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
    <View style={s.content}>
      {settingsOpen ? <SettingsScreen
        preferences={preferences} budget={budget} categories={categoryList} items={items}
        recurringTransactions={recurringTransactions} savingsGoals={savingsGoals} csvProfiles={allCsvProfiles} recordingRecurringId={recordingRecurringId}
        cycle={budgetCycle} currencyCode={preferences.currencyCode}
        onClose={() => setSettingsOpen(false)} onChooseCurrency={() => setSelectionSheet('currency')}
        onChooseLanguage={() => setSelectionSheet('language')} onEditBudget={openBudgetEditor}
        onAddCategory={() => openCategoryEditor()} onEditCategory={openCategoryEditor}
        onRemoveCategory={removeCategory} onReorderCategory={(from, to) => void reorderCategories(from, to)}
        onAddSavingsGoal={() => openGoalEditor()} onEditSavingsGoal={openGoalEditor} onRemoveSavingsGoal={removeSavingsGoal}
        onAddContribution={openContributionEditor} onViewContributions={goal => void openContributionHistory(goal)}
        onAddRecurring={() => openRecurringEditor()} onEditRecurring={openRecurringEditor}
        onRemoveRecurring={removeRecurring} onRecordRecurring={item => void recordRecurring(item)}
        onToggleReminders={() => void toggleReminders()}
        onOpenGuide={setGuide} onExportCsv={() => setCsvEditor(true)}
        onImportCsv={() => void openCsvImport()}
        onRemoveCsvProfile={removeCsvProfile}
        onExportBackup={() => void exportBackup()} onRestoreBackup={() => void importBackup()}
        onClearData={clearData} onToggleAppLock={() => void toggleAppLock()} lockBusy={lockBusy}
      /> : <>
        {tab === 'Tap' && <TapScreen {...{ amount, categoryId, setCategoryId, categories: categoryList, date, setDate, note, setNote, noteEditing, setNoteEditing, keyboardVisible, kind: transactionKind, setKind: setTransactionKind, paymentMethod, setPaymentMethod, receiptUri, onPickReceipt: () => void pickReceipt(false), onSplit: openSplitEditor, appendDigit, backspace, amountMinor, save, currencyCode: preferences.currencyCode, onPickDate: () => { setDatePickerTarget('new'); setMonthCursor(date); setDatePicker(true); } }} onAddCategory={() => openCategoryEditor()} />}
        {tab === 'History' && <HistoryScreen {...{ filter, setFilter, searchQuery, setSearchQuery, groups, total, currencyCode: preferences.currencyCode, onOpenSettings: () => setSettingsOpen(true), onEdit: openEdit, onDelete: deleteExpense, onRestore: restoreExpense }} />}
        {tab === 'Analytics' && <AnalyticsScreen items={items} categories={categoryList} recurringTransactions={recurringTransactions} budget={budget} budgetSpent={budgetSpent} currencyCode={preferences.currencyCode} onOpenSettings={() => setSettingsOpen(true)} onEditBudget={openBudgetEditor} onExportCsv={(report, options) => void exportSpendingCsv(report, options)} onExportPdf={(report, options) => void exportSpendingPdf(report, options)} />}
      </>}
    </View>
    {!keyboardVisible && !settingsOpen && <View style={s.tabBar}>
      <BlurView pointerEvents="none" intensity={42} tint="dark" style={StyleSheet.absoluteFill} />
      {(['History', 'Tap', 'Analytics'] as Tab[]).map(item => <Pressable key={item} accessibilityRole="tab" accessibilityLabel={item === 'Tap' ? 'Add' : item === 'Analytics' ? 'Insights' : item} accessibilityState={{ selected: tab === item }} onPress={() => { Keyboard.dismiss(); setNoteEditing(false); setTab(item); }} style={({ pressed }) => [s.tabButton, tab === item && s.tabButtonActive, pressed && { opacity: 0.72 }]}>
        <TabIcon name={item} color={tab === item ? colors.teal : colors.muted} />
        <Text style={[s.tabText, tab === item && s.selectedTab]}>{item === 'Tap' ? 'Add' : item === 'Analytics' ? 'Insights' : item}</Text>
      </Pressable>)}
    </View>}
    <DatePickerModal visible={datePicker} selected={datePickerTarget === 'new' ? date : datePickerTarget === 'edit' ? editDate : datePickerTarget === 'recurring' ? recurringDateDraft : contributionDateDraft} cursor={monthCursor} setCursor={setMonthCursor} onClose={() => setDatePicker(false)} onSelect={d => { if (datePickerTarget === 'new') setDate(d); else if (datePickerTarget === 'edit') setEditDate(d); else if (datePickerTarget === 'recurring') { setRecurringDateDraft(d); setRecurringAnchorDayDraft(d.getDate()); } else setContributionDateDraft(d); setDatePicker(false); }} />
    <BudgetEditor visible={budgetEditor} amount={budgetDraft} setAmount={setBudgetDraft} cycleDay={cycleDraft} setCycleDay={setCycleDraft} currencyCode={preferences.currencyCode} onClose={() => setBudgetEditor(false)} onSave={() => void commitBudget()} />
    <SavingsGoalEditor visible={goalEditorVisible} editing={editingGoalId !== null} title={goalTitleDraft} setTitle={setGoalTitleDraft} target={goalTargetDraft} setTarget={setGoalTargetDraft} saved={goalSavedDraft} setSaved={setGoalSavedDraft} currencyCode={preferences.currencyCode} busy={goalSaving} onClose={() => setGoalEditorVisible(false)} onSave={() => void commitSavingsGoal()} />
    <SavingsContributionEditor visible={contributionEditorVisible} goal={contributionGoal} amount={contributionAmountDraft} setAmount={setContributionAmountDraft} date={contributionDateDraft} onPickDate={() => { setDatePickerTarget('contribution'); setMonthCursor(contributionDateDraft); setDatePicker(true); }} note={contributionNoteDraft} setNote={setContributionNoteDraft} currencyCode={preferences.currencyCode} busy={contributionSaving} onClose={() => setContributionEditorVisible(false)} onSave={() => void commitContribution()} />
    <SavingsContributionHistory visible={contributionHistoryVisible} goal={contributionGoal} rows={contributionRows} currencyCode={preferences.currencyCode} onClose={() => setContributionHistoryVisible(false)} />
    <RecurringEditor visible={recurringEditorVisible} editing={editingRecurringId !== null} amount={recurringAmountDraft} setAmount={setRecurringAmountDraft} categoryId={recurringCategoryDraft} setCategoryId={setRecurringCategoryDraft} categories={categoryList} note={recurringNoteDraft} setNote={setRecurringNoteDraft} frequency={recurringFrequencyDraft} setFrequency={setRecurringFrequencyDraft} nextDueDate={recurringDateDraft} onPickDate={() => { setDatePickerTarget('recurring'); setMonthCursor(recurringDateDraft); setDatePicker(true); }} currencyCode={preferences.currencyCode} onClose={() => setRecurringEditorVisible(false)} onSave={() => void commitRecurring()} />
    <CategoryEditor visible={categoryEditor !== undefined} item={categoryEditor ?? null} name={categoryNameDraft} setName={setCategoryNameDraft} emoji={categoryEmojiDraft} setEmoji={setCategoryEmojiDraft} budget={categoryBudgetDraft} setBudget={setCategoryBudgetDraft} currencyCode={preferences.currencyCode} onClose={() => setCategoryEditor(undefined)} onSave={() => void commitCategory()} />
    <EditExpenseModal item={editingExpense} categories={categoryList} amount={editAmount} setAmount={setEditAmount} categoryId={editCategory} setCategoryId={setEditCategory} note={editNote} setNote={setEditNote} date={editDate} kind={editKind} setKind={setEditKind} paymentMethod={editPaymentMethod} setPaymentMethod={setEditPaymentMethod} receiptUri={editReceiptUri} onPickReceipt={() => void pickReceipt(true)} currencyCode={preferences.currencyCode} onPickDate={() => { setDatePickerTarget('edit'); setMonthCursor(editDate); setDatePicker(true); }} onSave={() => void commitEdit()} onArchive={() => editingExpense && void archiveExpense(editingExpense)} onClose={() => setEditingExpense(null)} />
    <SplitExpenseEditor visible={splitEditorVisible} totalMinor={amountMinor} currencyCode={preferences.currencyCode} categories={categoryList} parts={splitParts} onChangePart={updateSplitPart} onAddPart={addSplitPart} onRemovePart={removeSplitPart} onClose={() => setSplitEditorVisible(false)} onSave={() => void commitSplit()} />
    <PreferencePicker visible={selectionSheet !== null} kind={selectionSheet} selected={selectionSheet === 'currency' ? preferences.currencyCode : preferences.languageCode} onClose={() => setSelectionSheet(null)} onSelect={value => {
      void updatePreferences({ ...preferences, ...(selectionSheet === 'currency' ? { currencyCode: value } : { languageCode: value as 'en' | 'ta' }) }).catch(error => {
        showActionError('Setting not updated', error, 'Tracky could not save this preference.');
      });
    }} />
    <CsvRangeModal visible={csvEditor} from={csvFrom} setFrom={setCsvFrom} to={csvTo} setTo={setCsvTo} includeNotes={csvIncludeNotes} setIncludeNotes={setCsvIncludeNotes} onClose={() => setCsvEditor(false)} onExport={() => void exportCsv()} />
    <CsvImportModal visible={csvImport !== null} headers={csvImport?.headers ?? []} mapping={csvImportMapping} onChangeMapping={setCsvImportMapping} dateFormat={csvDateFormat} onChangeDateFormat={setCsvDateFormat} records={mappedCsv.records} errors={mappedCsv.errors} currencyCode={preferences.currencyCode} busy={csvImportBusy} profiles={csvProfiles} onSelectProfile={profile => { setCsvImportMapping(profile.mapping); setCsvDateFormat(profile.dateFormat); }} onSaveProfile={(name, mapping, dateFormat) => void saveCurrentCsvProfile(name, mapping, dateFormat)} onClose={() => setCsvImport(null)} onImport={() => void commitCsvImport()} />
    <FirstRunSetup visible={preferencesReady && !preferences.onboardingCompleted} currencyCode={preferences.currencyCode} currencyName={currencyNames[preferences.currencyCode] ?? preferences.currencyCode} budget={onboardingBudgetDraft} onChangeBudget={setOnboardingBudgetDraft} onChooseCurrency={() => setSelectionSheet('currency')} onComplete={() => void finishFirstRunSetup()} onSkip={() => void finishFirstRunSetup(true)} />
    <QuickLaunchGuide visible={guide !== null} guide={guide} onClose={() => setGuide(null)} />
    {undoDeleteId && <View style={s.undoBar}><Text style={s.undoText}>Transaction deleted</Text><Pressable accessibilityRole="button" onPress={() => void undoDelete()}><Text style={s.undoAction}>UNDO</Text></Pressable></View>}
    </KeyboardAvoidingView>
    {appLocked && <View style={s.lockOverlay}><BlurView intensity={70} tint="dark" style={StyleSheet.absoluteFill} /><View style={s.lockCard}><Text style={s.lockIcon}>◉</Text><Text style={s.lockTitle}>Tracky is locked</Text><Text style={s.lockSubtitle}>Unlock with Face ID or your device passcode.</Text><Pressable disabled={lockBusy} accessibilityRole="button" onPress={() => void unlockTracky()} style={s.unlockButton}><Text style={s.unlockButtonText}>{lockBusy ? 'Checking…' : 'Unlock Tracky'}</Text></Pressable></View></View>}
  </SafeAreaView>;
}

type TapProps = {
  amount: string; categoryId: string; setCategoryId: (v: string) => void; categories: CategoryRow[];
  onAddCategory: () => void;
  date: Date; setDate: (v: Date) => void; note: string; setNote: (v: string) => void;
  noteEditing: boolean; setNoteEditing: (v: boolean) => void; keyboardVisible: boolean; currencyCode: string;
  kind: TransactionKind; setKind: (v: TransactionKind) => void; paymentMethod: PaymentMethod; setPaymentMethod: (v: PaymentMethod) => void;
  receiptUri: string | null; onPickReceipt: () => void; onSplit: () => void;
  appendDigit: (v: string) => void; backspace: () => void; amountMinor: number; save: () => void;
  onPickDate: () => void;
};

function TapScreen(p: TapProps) {
  const keypad = ['1','2','3','4','5','6','7','8','9','.','0','⌫'];
  const [availableHeight, setAvailableHeight] = React.useState(0);
  const [moreOptionsOpen, setMoreOptionsOpen] = React.useState(false);
  const [step, setStep] = React.useState<0 | 1 | 2>(0);
  const incomeSinglePage = p.kind === 'income';
  const compact = availableHeight < 700;
  const keypadGap = compact ? 6 : 8;
  const fixedContent = 360;
  const buttonHeight = compact ? 48 : 56;
  const outerPadding = compact ? 8 : 20;
  const keyHeight = availableHeight > 0
    ? Math.max(compact ? 62 : 72, Math.min(compact ? 84 : 96, Math.floor((availableHeight - fixedContent - buttonHeight - keypadGap * 3 - outerPadding) / 4)))
    : 76;
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const isToday = sameDay(p.date, today);
  const isYesterday = sameDay(p.date, yesterday);
  const selectedDateLabel = isToday
    ? 'Today'
    : isYesterday
      ? 'Yesterday'
      : p.date.toLocaleDateString('en', { month: 'short', day: 'numeric', year: p.date.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  const transactionLabel = p.kind === 'income' ? 'Income' : p.kind === 'credit' ? 'Refund' : 'Expense';
  const hasCategory = p.categories.some(category => category.id === p.categoryId);
  const selectedCategory = p.categories.find(category => category.id === p.categoryId);
  const goNext = () => {
    if (step === 0 && p.amountMinor <= 0) return;
    if (step === 1 && !hasCategory) return;
    Keyboard.dismiss();
    p.setNoteEditing(false);
    setStep(current => current === 0 ? 1 : 2);
  };
  const goBack = () => {
    Keyboard.dismiss();
    p.setNoteEditing(false);
    setStep(current => current === 2 ? 1 : 0);
  };
  const categorySelection = <>
    <Text style={s.wizardPrompt}>Choose a category</Text>
    <Text style={s.wizardHelp}>{money(p.amountMinor, p.currencyCode)} · {transactionLabel}</Text>
    <View style={s.categoryGrid}>
      {p.categories.map(cat => <Pressable key={cat.id} accessibilityRole="button" accessibilityState={{ selected: p.categoryId === cat.id }} onPress={() => p.setCategoryId(cat.id)} style={[s.categoryGridOption, p.categoryId === cat.id && s.categoryGridOptionSelected]}>
        <Text style={s.categoryGridEmoji}>{cat.emoji}</Text>
        <Text numberOfLines={1} style={[s.categoryGridLabel, p.categoryId === cat.id && s.categoryGridLabelSelected]}>{cat.name}</Text>
        {p.categoryId === cat.id && <Text style={s.categoryGridCheck}>✓</Text>}
      </Pressable>)}
    </View>
    <Pressable accessibilityRole="button" onPress={p.onAddCategory} style={s.categoryGridAddButton}>
      <Text style={s.categoryGridAddIcon}>＋</Text>
      <Text style={s.categoryGridAddLabel}>Add category</Text>
    </Pressable>
  </>;
  const noteField = <>
    <Text style={s.addSectionLabel}>Note · optional</Text>
    <TextInput value={p.note} onChangeText={p.setNote} onFocus={() => p.setNoteEditing(true)} onBlur={() => p.setNoteEditing(false)} placeholder={`What was this ${transactionLabel.toLowerCase()} for?`} placeholderTextColor={colors.muted} maxLength={140} returnKeyType="done" onSubmitEditing={() => { Keyboard.dismiss(); p.setNoteEditing(false); }} style={[s.addNoteInput, compact && s.addNoteInputCompact]} accessibilityLabel={`Optional ${transactionLabel.toLowerCase()} note`} />
  </>;
  return <View onLayout={event => setAvailableHeight(event.nativeEvent.layout.height)} style={[s.tapFixed, { paddingHorizontal: 20, paddingTop: compact ? 4 : 10, paddingBottom: compact ? 4 : 10 }]}>
      <View style={s.wizardFrame}>
        <View style={s.wizardTop}>
          <View style={s.wizardHeading}><Text style={s.wizardStepCount}>{incomeSinglePage ? 'ONE PAGE' : `STEP ${step + 1} OF 3`}</Text><Text style={s.wizardTitle}>{step === 0 ? transactionLabel : step === 1 ? 'Category' : 'Payment'}</Text></View>
        </View>
        <View style={s.wizardProgress}>{(incomeSinglePage ? [0] : [0, 1, 2]).map(index => <View key={index} style={[s.wizardProgressSegment, (incomeSinglePage || index <= step) && s.wizardProgressActive]} />)}</View>
        <ScrollView
          style={s.wizardCard}
          contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', gap: 14, paddingVertical: 8 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
        >
          {step === 0 && <View style={{ flexGrow: 1, justifyContent: incomeSinglePage ? 'flex-start' : 'space-between', gap: incomeSinglePage ? 14 : 0, paddingVertical: 10 }}>
            <TransactionKindSelector value={p.kind} allowRefund={false} onChange={kind => {
              p.setKind(kind);
              if (kind === 'income') {
                p.setNote('');
                p.setNoteEditing(false);
                Keyboard.dismiss();
              }
            }} />
            <View style={s.amountHero}>
              <Text style={s.amountPrompt}>{incomeSinglePage ? 'How much did you receive?' : 'How much?'}</Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={s.wizardAmount}>{`${p.currencyCode === 'LKR' ? 'Rs' : p.currencyCode} ${p.amount}`}</Text>
            </View>
            <View style={s.dateQuickRow}>
              <Pressable accessibilityRole="button" accessibilityState={{ selected: isToday }} onPress={() => p.setDate(dayStart(new Date()))} style={[s.dateQuickOption, isToday && s.dateQuickOptionSelected]}>
                <Text style={[s.dateQuickText, isToday && s.dateQuickTextSelected]}>Today</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityState={{ selected: isYesterday }} onPress={() => p.setDate(dayStart(yesterday))} style={[s.dateQuickOption, isYesterday && s.dateQuickOptionSelected]}>
                <Text style={[s.dateQuickText, isYesterday && s.dateQuickTextSelected]}>Yesterday</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={selectedDateLabel === 'Today' || selectedDateLabel === 'Yesterday' ? 'Set date' : `Set date, selected ${selectedDateLabel}`} accessibilityState={{ selected: !isToday && !isYesterday }} onPress={p.onPickDate} style={[s.dateQuickOption, !isToday && !isYesterday && s.dateQuickOptionSelected]}>
                <Text style={[s.dateQuickText, !isToday && !isYesterday && s.dateQuickTextSelected]}>Set date</Text>
              </Pressable>
            </View>
            <View style={s.wizardDivider} />
            {!p.keyboardVisible && <View style={[s.keypad, { gap: keypadGap }]}>
              {keypad.map((key, index) => <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityLabel={key === '⌫' ? 'Delete last digit' : key === '.' ? 'Decimal point' : `Enter ${key}`}
                onPress={() => key === '⌫' ? p.backspace() : p.appendDigit(key)}
                style={({ pressed }) => [s.key, { height: keyHeight }, pressed && s.keyPressed, index === 11 && s.keySpecial]}
              >
                <Text style={s.keyText}>{key === '⌫' ? '←' : key}</Text>
              </Pressable>)}
            </View>}
          </View>}
          {step === 1 && !incomeSinglePage && <>{categorySelection}{noteField}</>}
          {step === 2 && <>
            <Text style={s.wizardPrompt}>{p.kind === 'income' ? 'How did you receive it?' : p.kind === 'credit' ? 'How was the refund received?' : 'Choose how you paid'}</Text>
            <Text numberOfLines={1} style={s.wizardHelp}>{money(p.amountMinor, p.currencyCode)} · {selectedCategory?.name ?? 'Category'}</Text>
            <AddPaymentMethodSelector value={p.paymentMethod} onChange={p.setPaymentMethod} compact={compact} vertical />
            {p.paymentMethod === 'other' && <Text style={s.paymentHint}>Choose one option to continue.</Text>}
          </>}
        </ScrollView>
        <View style={s.wizardNavigation}>
          {!incomeSinglePage && step > 0 && <Pressable accessibilityRole="button" onPress={goBack} style={s.wizardBackButton}><Text style={s.wizardBackText}>Back</Text></Pressable>}
          {incomeSinglePage
            ? <Pressable accessibilityRole="button" disabled={p.amountMinor <= 0} onPress={p.save} style={[s.wizardNextButton, p.amountMinor <= 0 && s.wizardNextDisabled]}><Text style={[s.wizardNextText, p.amountMinor <= 0 && s.wizardNextDisabledText]}>Save income</Text></Pressable>
            : step < 2
            ? <Pressable accessibilityRole="button" disabled={step === 0 ? p.amountMinor <= 0 : !hasCategory} onPress={goNext} style={[s.wizardNextButton, (step === 0 ? p.amountMinor <= 0 : !hasCategory) && s.wizardNextDisabled]}><Text style={[s.wizardNextText, (step === 0 ? p.amountMinor <= 0 : !hasCategory) && s.wizardNextDisabledText]}>Next</Text></Pressable>
            : <Pressable accessibilityRole="button" disabled={p.paymentMethod === 'other'} onPress={p.save} style={[s.wizardNextButton, p.paymentMethod === 'other' && s.wizardNextDisabled]}><Text style={[s.wizardNextText, p.paymentMethod === 'other' && s.wizardNextDisabledText]}>{p.paymentMethod === 'other' ? 'Choose a method' : `Save ${transactionLabel.toLowerCase()}`}</Text></Pressable>}
        </View>
      </View>
      <Modal visible={moreOptionsOpen} transparent animationType="slide" onRequestClose={() => setMoreOptionsOpen(false)}>
        <View style={s.modalShade}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close additional transaction options" style={StyleSheet.absoluteFill} onPress={() => setMoreOptionsOpen(false)} />
          <View style={s.moreOptionsSheet}>
            <View style={s.moreOptionsHeading}><View><Text style={s.modalTitle}>More options</Text><Text style={s.settingsRowSub}>These details are optional.</Text></View><Pressable accessibilityRole="button" accessibilityLabel="Close options" onPress={() => setMoreOptionsOpen(false)} style={s.preferenceClose}><Text style={s.preferenceCloseText}>×</Text></Pressable></View>
            <View style={s.optionGroup}><Text style={s.optionLabel}>Date</Text><Pressable accessibilityRole="button" onPress={() => { setMoreOptionsOpen(false); p.onPickDate(); }} style={s.dateEditButton}><Text style={s.dateText}>{selectedDateLabel}</Text><Text style={s.muted}>Change</Text></Pressable></View>
            <View style={s.transactionActionRow}>
              <Pressable accessibilityRole="button" onPress={() => { setMoreOptionsOpen(false); p.onPickReceipt(); }} style={s.transactionAction}><Text style={s.transactionActionText}>{p.receiptUri ? '▣ Change receipt' : '＋ Add receipt'}</Text></Pressable>
              {p.kind === 'expense' && <Pressable accessibilityRole="button" disabled={p.amountMinor <= 0} onPress={() => { setMoreOptionsOpen(false); p.onSplit(); }} style={[s.transactionAction, p.amountMinor <= 0 && s.actionDisabled]}><Text style={s.transactionActionText}>Split purchase</Text></Pressable>}
            </View>
            <Pressable accessibilityRole="button" onPress={() => setMoreOptionsOpen(false)} style={s.moreOptionsDone}><Text style={s.moreOptionsDoneText}>Done</Text></Pressable>
          </View>
        </View>
      </Modal>
  </View>;
}

function TransactionKindSelector({ value, onChange, allowRefund = false }: { value: TransactionKind; onChange: (value: TransactionKind) => void; allowRefund?: boolean }) {
  const options: Array<{ value: TransactionKind; label: string }> = [
    { value: 'expense', label: 'Expense' },
    { value: 'income', label: 'Income' },
    ...(allowRefund ? [{ value: 'credit' as const, label: 'Refund' }] : []),
  ];
  return <View style={s.transactionSelectorRow}>
    {options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityState={{ selected: value === option.value }} onPress={() => onChange(option.value)} style={[s.transactionSelector, value === option.value && s.transactionSelectorActive]}>
      <Text style={[s.transactionSelectorText, value === option.value && s.transactionSelectorTextActive]}>{option.label}</Text>
    </Pressable>)}
  </View>;
}

function PaymentMethodSelector({ value, onChange }: { value: PaymentMethod; onChange: (value: PaymentMethod) => void }) {
  const options: Array<{ value: PaymentMethod; label: string }> = [
    { value: 'cash', label: 'Cash' },
    { value: 'card', label: 'Card' },
    { value: 'bank', label: 'Transfer' },
    { value: 'other', label: 'Other' },
  ];
  return <View style={s.transactionSelectorRow}>
    {options.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityState={{ selected: value === option.value }} onPress={() => onChange(option.value)} style={[s.transactionSelector, value === option.value && s.paymentSelectorActive]}>
      <Text style={[s.transactionSelectorText, value === option.value && s.transactionSelectorTextActive]}>{option.label}</Text>
    </Pressable>)}
  </View>;
}

function AddPaymentMethodSelector({ value, onChange, compact = false, vertical = false }: { value: PaymentMethod; onChange: (value: PaymentMethod) => void; compact?: boolean; vertical?: boolean }) {
  const options: Array<{ value: Exclude<PaymentMethod, 'other'>; label: string; description: string; accessibilityLabel: string; icon: string }> = [
    { value: 'cash', label: 'Cash', description: 'Notes and coins', accessibilityLabel: 'Cash payment', icon: '◉' },
    { value: 'card', label: 'Card', description: 'Credit or debit card', accessibilityLabel: 'Card payment', icon: '▰' },
    { value: 'bank', label: 'Transfer', description: 'Online or bank transfer', accessibilityLabel: 'Bank or online transfer', icon: '↗' },
  ];
  return <View style={[s.addPaymentRow, vertical && s.addPaymentRowVertical]}>
    {options.map(option => {
      const selectedStyle = option.value === 'card' ? s.paymentCardActive : option.value === 'cash' ? s.paymentCashActive : s.paymentOnlineActive;
      const iconStyle = option.value === 'card' ? s.paymentCardIcon : option.value === 'cash' ? s.paymentCashIcon : s.paymentOnlineIcon;
      return <Pressable key={option.value} accessibilityRole="button" accessibilityLabel={option.accessibilityLabel} accessibilityState={{ selected: value === option.value }} onPress={() => onChange(option.value)} style={[s.addPaymentOption, compact && s.addPaymentOptionCompact, vertical && s.addPaymentOptionVertical, value === option.value && selectedStyle]}>
        <Text style={[s.addPaymentIcon, value === option.value && iconStyle]}>{option.icon}</Text>
        <View style={vertical && s.addPaymentTextGroup}>
          <Text style={[s.addPaymentText, vertical && s.addPaymentTextLarge, value === option.value && s.addPaymentTextSelected]}>{option.label}</Text>
          {vertical && <Text style={s.addPaymentDescription}>{option.description}</Text>}
        </View>
      </Pressable>;
    })}
  </View>;
}

function SettingsSlidersIcon() {
  return <View style={s.slidersIcon}>
    <View style={s.sliderTrack}><View style={[s.sliderKnob, { left: 5 }]} /></View>
    <View style={s.sliderTrack}><View style={[s.sliderKnob, { right: 5 }]} /></View>
  </View>;
}

function TabIcon({ name, color }: { name: Tab; color: string }) {
  return <Svg width={23} height={23} viewBox="0 0 24 24" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    {name === 'History' && <>
      <Path d="M5 6.5h14M5 12h14M5 17.5h14" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
      <Circle cx={3} cy={6.5} r={0.7} fill={color} /><Circle cx={3} cy={12} r={0.7} fill={color} /><Circle cx={3} cy={17.5} r={0.7} fill={color} />
    </>}
    {name === 'Tap' && <>
      <Circle cx={12} cy={12} r={8.5} stroke={color} strokeWidth={1.8} />
      <Path d="M12 8v8M8 12h8" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
    </>}
    {name === 'Analytics' && <Path d="M4 19V5M4 19h16M8 15l3-4 3 2 5-7" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />}
  </Svg>;
}

function HistoryScreen({ filter, setFilter, searchQuery, setSearchQuery, groups, total, currencyCode, onOpenSettings, onEdit, onDelete, onRestore }: { filter: Filter; setFilter: (f: Filter) => void; searchQuery: string; setSearchQuery: (value: string) => void; groups: [string, ExpenseRow[]][]; total: number; currencyCode: string; onOpenSettings: () => void; onEdit: (item: ExpenseRow) => void; onDelete: (item: ExpenseRow) => void; onRestore: (item: ExpenseRow) => void }) {
  const sections = useMemo<HistorySection[]>(() => groups.map(([title, data]) => ({ title, data })), [groups]);
  return <>
    <View style={s.header}><Text style={s.title}>Transactions</Text><Pressable accessibilityRole="button" accessibilityLabel="Settings" onPress={onOpenSettings} style={s.settingsButton}><SettingsSlidersIcon /></Pressable></View>
    <View style={s.searchBox}>
      <Svg width={19} height={19} viewBox="0 0 24 24" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Circle cx={10.8} cy={10.8} r={6.5} stroke={colors.muted} strokeWidth={1.8} fill="none" /><Path d="m16 16 4 4" stroke={colors.muted} strokeWidth={1.8} strokeLinecap="round" /></Svg>
      <TextInput value={searchQuery} onChangeText={setSearchQuery} placeholder="Search category, note, or amount" placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} returnKeyType="search" onSubmitEditing={() => Keyboard.dismiss()} style={s.searchInput} accessibilityLabel="Search transactions" />
      {searchQuery.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="Clear transaction search" onPress={() => setSearchQuery('')} style={s.searchClear}><Text style={s.searchClearText}>×</Text></Pressable>}
    </View>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.filterScroller} contentContainerStyle={s.filters}>
      {filters.map(f => <Pressable key={f} accessibilityRole="button" accessibilityState={{ selected: filter === f }} onPress={() => setFilter(f)} style={[s.filterPill, filter === f && s.filterActive]}><Text style={[s.filterText, filter === f && s.filterTextActive]}>{f}</Text></Pressable>)}
    </ScrollView>
    <SectionList<ExpenseRow, HistorySection>
      style={s.historyList}
      contentContainerStyle={[s.historyContent, sections.length === 0 && { flexGrow: 1 }]}
      sections={sections}
      keyExtractor={item => item.id}
      stickySectionHeadersEnabled={false}
      initialNumToRender={12}
      maxToRenderPerBatch={12}
      windowSize={7}
      renderSectionHeader={({ section }) => {
        const dayTotal = filteredTotal(section.data);
        const dayIncome = section.data.filter(item => item.kind === 'income').reduce((sum, item) => sum + item.amount_minor, 0);
        return <View style={s.dayHeader}><Text style={s.dayLabel}>{dateLabel(section.data[0].occurred_at)}</Text><Text style={s.daySum}>{dayIncome > 0 ? `Income ${money(dayIncome, currencyCode)} · ` : ''}{money(dayTotal, currencyCode)}</Text></View>;
      }}
      renderItem={({ item }) => <SwipeableExpenseRow item={item} currencyCode={currencyCode} archived={filter === 'Archived'} onEdit={() => onEdit(item)} onDelete={() => onDelete(item)} onRestore={() => onRestore(item)} />}
      ListEmptyComponent={<View style={s.empty}><Text style={s.emptyTitle}>{searchQuery.trim() ? 'No matching transactions' : filter === 'Archived' ? 'Your archive is empty' : 'No transactions in this period'}</Text><Text style={s.muted}>{searchQuery.trim() ? 'Try another category, note, or amount.' : filter === 'Archived' ? 'Archived entries you restore will return to History.' : 'Tap the center button to add your first entry.'}</Text></View>}
    />
    <View style={s.totalBar}><Text style={s.totalLabel}>Total</Text><Text style={s.totalValue}>{money(total, currencyCode)}</Text></View>
  </>;
}

const ROW_ACTIONS_WIDTH = 184;

function SwipeableExpenseRow({ item, archived, currencyCode, onEdit, onDelete, onRestore }: { item: ExpenseRow; currencyCode: string; archived: boolean; onEdit: () => void; onDelete: () => void; onRestore: () => void }) {
  const translateX = React.useRef(new Animated.Value(0)).current;
  const entryLabel = item.kind === 'income' ? 'income' : item.category_name;
  const snap = (value: number) => Animated.spring(translateX, { toValue: value, useNativeDriver: false, speed: 24, bounciness: 0 }).start();
  const panResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dx) > 18 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.25,
    onPanResponderMove: (_, gesture) => translateX.setValue(Math.max(-ROW_ACTIONS_WIDTH, Math.min(0, gesture.dx))),
    onPanResponderRelease: (_, gesture) => snap(gesture.dx < -52 ? -ROW_ACTIONS_WIDTH : 0),
    onPanResponderTerminate: () => snap(0),
  }), [translateX]);
  return <View style={s.expenseRowWrap}>
    <View style={s.rowActions}>
      {archived
        ? <>
          <Pressable accessibilityRole="button" accessibilityLabel={`Restore ${entryLabel} entry`} onPress={() => { snap(0); onRestore(); }} style={[s.rowAction, s.restoreAction]}><Text style={s.rowActionText}>Restore</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${entryLabel} entry`} onPress={() => { snap(0); onDelete(); }} style={[s.rowAction, s.deleteAction]}><Text style={s.rowActionText}>Delete</Text></Pressable>
        </>
        : <>
          <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${entryLabel} entry`} onPress={() => { snap(0); onEdit(); }} style={[s.rowAction, s.editAction]}><Text style={s.rowActionText}>Edit</Text></Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${entryLabel} entry`} onPress={() => { snap(0); onDelete(); }} style={[s.rowAction, s.deleteAction]}><Text style={s.rowActionText}>Delete</Text></Pressable>
        </>}
    </View>
    <Animated.View {...panResponder.panHandlers} style={[s.expenseContent, { transform: [{ translateX }] }]}>
      <View style={[s.emojiTile, item.kind === 'income' ? { backgroundColor: '#153B38' } : { backgroundColor: item.category_color }]}><Text style={s.rowEmoji}>{item.kind === 'income' ? '💰' : item.emoji}</Text></View>
      <View style={s.rowDetails}><Text style={s.rowTitle}>{item.kind === 'income' ? 'Income' : `${item.category_name}${item.split_group_id ? ' · Split' : item.kind === 'credit' ? ' · Refund' : ''}`}</Text><Text numberOfLines={1} style={s.rowSubtitle}>{[item.note, item.receipt_uri ? 'Receipt' : ''].filter(Boolean).join(' · ') || ' '}</Text></View>
      <View style={s.rowAmount}><Text style={[s.amountLine, item.kind !== 'expense' && { color: colors.teal }]}>{item.kind !== 'expense' ? '+' : ''}{money(item.amount_minor, currencyCode)}</Text><Text numberOfLines={1} style={[s.rowSubtitle, item.kind !== 'income' && { color: paymentMethodColor(item.payment_method) }]}>{item.kind === 'income' ? new Date(item.occurred_at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' }) : `${paymentMethodLabel(item.payment_method)} · ${new Date(item.occurred_at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })}`}</Text></View>
    </Animated.View>
  </View>;
}

function EditExpenseModal({ item, categories: categoryList, amount, setAmount, categoryId, setCategoryId, note, setNote, date, kind, setKind, paymentMethod, setPaymentMethod, receiptUri, onPickReceipt, currencyCode, onPickDate, onSave, onArchive, onClose }: { item: ExpenseRow | null; categories: CategoryRow[]; amount: string; setAmount: (v: string) => void; categoryId: string; setCategoryId: (v: string) => void; note: string; setNote: (v: string) => void; date: Date; kind: TransactionKind; setKind: (v: TransactionKind) => void; paymentMethod: PaymentMethod; setPaymentMethod: (v: PaymentMethod) => void; receiptUri: string | null; onPickReceipt: () => void; currencyCode: string; onPickDate: () => void; onSave: () => void; onArchive: () => void; onClose: () => void }) {
  return <Modal visible={item !== null} transparent animationType="slide" onRequestClose={onClose}>
    <View style={s.modalShade}><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.editSheet}>
      <Text style={s.modalTitle}>Edit transaction</Text>
      <Text style={s.fieldLabel}>Amount · {currencyCode}</Text>
      <TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" style={s.budgetInput} accessibilityLabel="Transaction amount" />
      {kind !== 'income' && <>
        <Text style={s.fieldLabel}>Category</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.editCategories}>{categoryList.map(category => <Pressable key={category.id} onPress={() => setCategoryId(category.id)} style={[s.categoryPill, categoryId === category.id && s.categorySelected]}><Text style={s.categoryLabel}>{category.emoji} {category.name}</Text></Pressable>)}</ScrollView>
      </>}
      {kind !== 'income' && <>
        <Text style={s.fieldLabel}>Note</Text>
        <TextInput value={note} onChangeText={setNote} placeholder="Optional note" placeholderTextColor={colors.muted} maxLength={140} style={s.noteInput} accessibilityLabel="Transaction note" />
      </>}
      <Text style={s.fieldLabel}>Date</Text>
      <Pressable accessibilityRole="button" onPress={onPickDate} style={s.dateEditButton}><Text style={s.dateText}>{date.toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric' })}</Text><Text style={s.muted}>Change</Text></Pressable>
      <TransactionKindSelector value={kind} allowRefund={kind === 'credit'} onChange={setKind} />
      {kind !== 'income' && <PaymentMethodSelector value={paymentMethod} onChange={setPaymentMethod} />}
      {kind !== 'income' && <Pressable accessibilityRole="button" onPress={onPickReceipt} style={s.transactionAction}><Text style={s.transactionActionText}>{receiptUri ? 'Replace receipt photo' : '＋ Attach receipt photo'}</Text></Pressable>}
      {kind !== 'income' && receiptUri && <Image source={{ uri: receiptUri }} resizeMode="cover" style={s.receiptPreview} accessibilityLabel="Attached receipt photo" />}
      <Pressable accessibilityRole="button" onPress={onSave} style={s.primaryButton}><Text style={s.primaryButtonText}>Save changes</Text></Pressable>
      {item && <Pressable accessibilityRole="button" onPress={onArchive} style={s.archiveButton}><Text style={s.archiveButtonText}>Archive transaction</Text></Pressable>}
      <Pressable accessibilityRole="button" onPress={onClose} style={s.cancelButton}><Text style={s.muted}>Cancel</Text></Pressable>
    </ScrollView></View>
  </Modal>;
}

function SettingsScreen({ preferences, budget, currencyCode, categories: categoryList, items, recurringTransactions, savingsGoals, csvProfiles, recordingRecurringId, cycle, lockBusy, onClose, onChooseCurrency, onChooseLanguage, onEditBudget, onAddCategory, onEditCategory, onRemoveCategory, onReorderCategory, onAddSavingsGoal, onEditSavingsGoal, onRemoveSavingsGoal, onAddContribution, onViewContributions, onRemoveCsvProfile, onAddRecurring, onEditRecurring, onRemoveRecurring, onRecordRecurring, onToggleReminders, onOpenGuide, onExportCsv, onImportCsv, onExportBackup, onRestoreBackup, onClearData, onToggleAppLock }: {
  preferences: AppPreferences; budget: BudgetSettings; currencyCode: string; categories: CategoryRow[]; items: ExpenseRow[];
  recurringTransactions: RecurringTransactionRow[]; savingsGoals: SavingsGoalRow[]; csvProfiles: CsvImportProfileRow[]; recordingRecurringId: string | null;
  cycle: { start: Date; end: Date }; lockBusy: boolean; onClose: () => void; onChooseCurrency: () => void;
  onChooseLanguage: () => void; onEditBudget: () => void; onAddCategory: () => void;
  onEditCategory: (category: CategoryRow) => void; onRemoveCategory: (category: CategoryRow) => void;
  onAddSavingsGoal: () => void; onEditSavingsGoal: (goal: SavingsGoalRow) => void; onRemoveSavingsGoal: (goal: SavingsGoalRow) => void;
  onAddContribution: (goal: SavingsGoalRow) => void; onViewContributions: (goal: SavingsGoalRow) => void;
  onRemoveCsvProfile: (profile: CsvImportProfileRow) => void;
  onReorderCategory: (from: number, to: number) => void; onAddRecurring: () => void;
  onEditRecurring: (item: RecurringTransactionRow) => void; onRemoveRecurring: (item: RecurringTransactionRow) => void;
  onRecordRecurring: (item: RecurringTransactionRow) => void;
  onToggleReminders: () => void;
  onOpenGuide: (key: 'shortcut' | 'backTap' | 'siri' | 'widget') => void; onExportCsv: () => void;
  onImportCsv: () => void; onExportBackup: () => void; onRestoreBackup: () => void; onClearData: () => void;
  onToggleAppLock: () => void;
}) {
  const savingsTargetTotal = savingsGoals.reduce((sum, goal) => sum + goal.target_minor, 0);
  const savingsSavedTotal = savingsGoals.reduce((sum, goal) => sum + goal.saved_minor, 0);
  const savingsOverallProgress = savingsTargetTotal > 0 ? savingsGoalProgress(savingsSavedTotal, savingsTargetTotal) : 0;
  return <View style={[s.settingsScreen, { overflow: 'hidden' }]}>
    <BlurView pointerEvents="none" intensity={18} tint="dark" style={StyleSheet.absoluteFill} />
    <View style={[s.settingsHeader, s.settingsHeaderRefined]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onClose} style={s.settingsBack}><Text style={s.settingsBackText}>‹</Text></Pressable>
      <Text style={s.title}>Settings</Text>
    </View>
    <ScrollView contentContainerStyle={s.settingsContent}>
      <Text style={s.settingsSectionTitle}>PREFERENCES</Text>
      <SettingsRow title="Currency" value={`${currencyCode} · ${currencyNames[currencyCode] ?? currencyCode}`} onPress={onChooseCurrency} />
      <SettingsRow title="Language" value={preferences.languageCode === 'ta' ? 'தமிழ்' : 'English'} onPress={onChooseLanguage} />
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>BUDGET</Text>
      <SettingsRow title="Monthly budget" value={budget.monthlyBudgetMinor === null ? 'Not set' : money(budget.monthlyBudgetMinor, currencyCode)} onPress={onEditBudget} />
      <SettingsRow title="Cycle starts" value={`Day ${budget.cycleStartDay} of each month`} onPress={onEditBudget} />
      <View style={[s.settingsInfoRow, s.settingsSwitchRow]}><View style={s.securityRowText}><Text style={s.settingsRowTitle}>Budget and bill reminders</Text><Text style={s.settingsRowSub}>Optional device notifications for 80% / 100% of budget and the next scheduled bill at 9:00 AM.</Text></View><Pressable accessibilityRole="switch" accessibilityState={{ checked: preferences.remindersEnabled, disabled: Platform.OS === 'web' }} disabled={Platform.OS === 'web'} onPress={onToggleReminders} style={[s.lockSwitch, preferences.remindersEnabled && s.lockSwitchOn]}><View style={[s.lockSwitchKnob, preferences.remindersEnabled && s.lockSwitchKnobOn]} /></Pressable></View>
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>SAVINGS GOALS</Text>
      <Text style={s.settingsHelper}>Track progress manually. Goal contributions do not create or change transactions.</Text>
      <View style={s.quickActionsCard}>
        {savingsGoals.length > 0 && <View style={s.savingsOverviewCard}>
          <View style={s.savingsOverviewHeader}>
            <View><Text style={s.savingsOverviewEyebrow}>TOTAL SAVED</Text><Text style={s.savingsOverviewAmount}>{money(savingsSavedTotal, currencyCode)}</Text></View>
            <Text style={s.savingsOverviewPercent}>{Math.round(savingsOverallProgress * 100)}%</Text>
          </View>
          <View accessibilityRole="progressbar" accessibilityLabel="Combined savings goal progress" accessibilityValue={{ min: 0, max: 100, now: Math.round(savingsOverallProgress * 100) }} style={s.savingsOverviewTrack}>
            <View style={[s.savingsOverviewFill, { width: `${savingsOverallProgress * 100}%` }]} />
          </View>
          <Text style={s.savingsOverviewFootnote}>{savingsGoals.length} goal{savingsGoals.length === 1 ? '' : 's'} · {money(Math.max(0, savingsTargetTotal - savingsSavedTotal), currencyCode)} remaining across targets</Text>
        </View>}
        {savingsGoals.length === 0
          ? <View style={s.savingsEmptyState}><Text style={s.savingsEmptyIcon}>◎</Text><Text style={s.savingsEmptyTitle}>Start with one goal</Text><Text style={s.savingsEmptyDescription}>Set a target, then record contributions as you save. Your goals stay separate from expenses and budgets.</Text></View>
          : savingsGoals.map(goal => <SavingsGoalSettingsRow key={goal.id} goal={goal} currencyCode={currencyCode} onEdit={() => onEditSavingsGoal(goal)} onRemove={() => onRemoveSavingsGoal(goal)} onAddContribution={() => onAddContribution(goal)} onViewContributions={() => onViewContributions(goal)} />)}
        <Pressable accessibilityRole="button" onPress={onAddSavingsGoal} style={s.addCategoryButton}><Text style={s.addCategoryText}>＋ Add savings goal</Text></Pressable>
      </View>
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>RECURRING TRANSACTIONS</Text>
      <Text style={s.settingsHelper}>Review each scheduled expense and record it when it’s due. Nothing is added automatically.</Text>
      <View style={s.quickActionsCard}>
        {recurringTransactions.length === 0
          ? <Text style={s.recurringEmpty}>No schedules yet. Add rent, subscriptions, or other regular expenses.</Text>
          : recurringTransactions.map(item => <RecurringSettingsRow key={item.id} item={item} currencyCode={currencyCode} busy={recordingRecurringId === item.id} onEdit={() => onEditRecurring(item)} onRemove={() => onRemoveRecurring(item)} onRecord={() => onRecordRecurring(item)} />)}
        <Pressable accessibilityRole="button" onPress={onAddRecurring} style={s.addCategoryButton}><Text style={s.addCategoryText}>＋ Add recurring expense</Text></Pressable>
      </View>
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>CATEGORIES</Text>
      <Text style={s.settingsHelper}>Tap a category to edit, or drag the handle to reorder.</Text>
      <BlurView intensity={24} tint="dark" style={s.categorySettingsCard}>
        {categoryList.map((category, index) => <CategorySettingsRow key={category.id} category={category} items={items} cycle={cycle} currencyCode={currencyCode} index={index} count={categoryList.length} onEdit={() => onEditCategory(category)} onRemove={() => onRemoveCategory(category)} onMove={onReorderCategory} />)}
        <Pressable accessibilityRole="button" onPress={onAddCategory} style={s.addCategoryButton}><Text style={s.addCategoryText}>＋ Add Category</Text></Pressable>
      </BlurView>
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>QUICK LAUNCH</Text>
      <View style={s.quickActionsCard}>
        <QuickSettingsRow icon="⚡" title="Shortcuts" detail={Platform.OS === 'ios' ? 'Open Tracky; confirm each save' : 'iPhone setup guide; no Android shortcut added'} action="See how" onPress={() => onOpenGuide('shortcut')} />
        <QuickSettingsRow icon="↗" title="Back Tap" detail={Platform.OS === 'ios' ? 'Assign your iPhone shortcut' : 'iPhone-only system setting'} action="See how" onPress={() => onOpenGuide('backTap')} />
        <QuickSettingsRow icon="🔒" title="Lock Screen widget" detail="Native widget target not added yet" action="Details" onPress={() => onOpenGuide('widget')} />
        <QuickSettingsRow icon="◉" title="Siri" detail={Platform.OS === 'ios' ? 'Use a phrase to open Tracky' : 'iPhone-only setup guide'} action="See how" onPress={() => onOpenGuide('siri')} />
      </View>
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>SECURITY</Text>
      <View style={[s.settingsInfoRow, s.settingsSwitchRow]}><View style={s.securityRowText}><Text style={s.settingsRowTitle}>App Lock</Text><Text style={s.settingsRowSub}>Optional Face ID / device biometrics with passcode fallback. Face ID testing needs an iOS development build.</Text></View><Pressable accessibilityRole="switch" accessibilityState={{ checked: preferences.appLockEnabled, disabled: lockBusy }} disabled={lockBusy} onPress={onToggleAppLock} style={[s.lockSwitch, preferences.appLockEnabled && s.lockSwitchOn]}><View style={[s.lockSwitchKnob, preferences.appLockEnabled && s.lockSwitchKnobOn]} /></Pressable></View>
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>ICLOUD DEVICE BACKUP</Text>
      <View style={s.settingsInfoRow}><Text style={s.settingsRowTitle}>Automatic backup is managed by iOS</Text><Text style={s.settingsRowSub}>When iCloud Backup is enabled in iPhone Settings → your name → iCloud → iCloud Backup, iOS may include Tracky’s encrypted app data. The database key is device-bound, so a device backup may not open on a different device. Before moving devices, save a manual JSON backup; it is not encrypted and contains transaction details and notes, so choose a trusted location.</Text></View>
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>MANUAL BACKUP</Text>
      <View style={s.quickActionsCard}><QuickSettingsRow icon="▣" title="Save backup to Files" detail="Choose On My iPhone or iCloud Drive in the share sheet" action="Save copy" onPress={onExportBackup} /><QuickSettingsRow icon="↻" title="Restore backup" detail="Check the file before replacing this device’s data" action="Choose file" onPress={onRestoreBackup} /></View>
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>DATA</Text>
      <View style={s.quickActionsCard}><QuickSettingsRow icon="⇧" title="Import transactions from CSV" detail="Preview rows, match columns, and skip duplicates" action="Choose file" onPress={onImportCsv} /><QuickSettingsRow icon="⇩" title="Export to CSV" detail="Choose a date range; includes payment methods" action="Export" onPress={onExportCsv} />
        {csvProfiles.length > 0 && <View style={s.profileSettingsBlock}><Text style={s.settingsHelper}>Saved CSV mappings</Text>{csvProfiles.map(profile => <View key={profile.id} style={s.profileSettingsRow}><Text style={s.favoriteSettingsLabel}>{profile.name} · {profile.headers.length} columns</Text><Pressable accessibilityRole="button" accessibilityLabel={`Delete ${profile.name} CSV profile`} onPress={() => onRemoveCsvProfile(profile)} style={s.favoriteRemoveButton}><Text style={s.favoriteRemoveText}>×</Text></Pressable></View>)}</View>}
        <Pressable accessibilityRole="button" onPress={onClearData} style={s.clearDataRow}><Text style={s.clearDataText}>Clear All Data</Text></Pressable></View>
      <Text style={[s.settingsSectionTitle, s.settingsSectionSpaced]}>ON-DEVICE PRIVACY</Text>
      <View style={s.settingsInfoRow}><Text style={s.settingsRowTitle}>Your data stays local in Tracky</Text><Text style={s.settingsRowSub}>Tracky has no bank connection or Tracky-operated cloud sync. Native builds encrypt the database on this device. Manual JSON backups are not encrypted and do not include receipt photos; save them only to a trusted location. Device backups may include app data according to your system settings.</Text></View>
      <Text style={s.settingsFootnote}>Changing currency changes how amounts are displayed. It does not convert old entries using exchange rates.</Text>
    </ScrollView>
  </View>;
}

function QuickSettingsRow({ icon, title, detail, action, onPress }: { icon: string; title: string; detail: string; action: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.quickSettingsRow, pressed && { opacity: 0.78, transform: [{ scale: 0.99 }] }]}><Text style={s.quickSettingsIcon}>{icon}</Text><View style={s.quickSettingsText}><Text style={s.quickSettingsTitle}>{title}</Text><Text numberOfLines={2} style={s.quickSettingsDetail}>{detail}</Text></View><View style={s.quickSettingsAction}><Text style={s.quickSettingsActionText}>{action} ›</Text></View></Pressable>;
}

function SavingsGoalSettingsRow({ goal, currencyCode, onEdit, onRemove, onAddContribution, onViewContributions }: { goal: SavingsGoalRow; currencyCode: string; onEdit: () => void; onRemove: () => void; onAddContribution: () => void; onViewContributions: () => void }) {
  const progress = savingsGoalProgress(goal.saved_minor, goal.target_minor);
  const completed = progress >= 1;
  const remaining = Math.max(0, goal.target_minor - goal.saved_minor);
  return <View style={[s.goalSettingsRow, s.goalSettingsRowRefined]}>
    <View style={s.goalSettingsMain}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${goal.title} savings goal, ${Math.round(progress * 100)} percent complete, ${money(goal.saved_minor, currencyCode)} saved of ${money(goal.target_minor, currencyCode)}`} accessibilityHint="Opens goal details" onPress={onEdit} style={({ pressed }) => [s.goalEditTarget, pressed && s.goalEditPressed]}>
        <View style={s.goalSettingsLine}>
          <View style={s.goalTitleGroup}>
            <Text numberOfLines={1} style={s.quickSettingsTitle}>{goal.title}</Text>
            <Text style={[s.goalStatus, completed && s.goalStatusComplete]}>{completed ? 'Goal reached' : `${money(remaining, currencyCode)} to go`}</Text>
          </View>
          <Text style={s.goalPercent}>{Math.round(progress * 100)}%</Text>
        </View>
        <View style={s.goalTrack}><View style={[s.categoryFill, s.goalFill, { width: `${progress * 100}%` }]} /></View>
        <View style={s.goalAmountLine}><Text style={s.goalAmountText}>{money(goal.saved_minor, currencyCode)} saved</Text><Text style={s.goalAmountText}>Target {money(goal.target_minor, currencyCode)}</Text></View>
      </Pressable>
      <View style={[s.goalActions, s.goalActionsRefined]}>
        <Pressable accessibilityRole="button" accessibilityLabel={`Add contribution to ${goal.title}`} onPress={onAddContribution} style={s.goalActionPrimary}><Text style={s.goalActionPrimaryText}>＋ Add contribution</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`View ${goal.title} contribution history`} onPress={onViewContributions} style={s.goalHistoryButton}><Text style={s.goalActionText}>History</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${goal.title} savings goal`} onPress={onRemove} style={s.goalRemoveButtonAccessible}><Text style={s.categoryRemoveText}>×</Text></Pressable>
      </View>
    </View>
  </View>;
}

function RecurringSettingsRow({ item, currencyCode, busy, onEdit, onRemove, onRecord }: { item: RecurringTransactionRow; currencyCode: string; busy: boolean; onEdit: () => void; onRemove: () => void; onRecord: () => void }) {
  const isDue = item.next_due_on <= localISODate(new Date());
  const dueLabel = new Date(`${item.next_due_on}T12:00:00`).toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' });
  return <View style={s.recurringRow}>
    <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${item.category_name} recurring expense`} onPress={onEdit} style={s.recurringMain}>
      <Text style={s.categorySettingEmoji}>{item.emoji}</Text>
      <View style={s.recurringDetails}>
        <Text style={s.quickSettingsTitle}>{item.category_name} · {money(item.amount_minor, currencyCode)}</Text>
        <Text style={s.quickSettingsDetail}>{item.frequency === 'weekly' ? 'Weekly' : 'Monthly'} · {isDue ? 'Due' : 'Next'} {dueLabel}{item.note ? ` · ${item.note}` : ''}</Text>
      </View>
    </Pressable>
    {isDue && <Pressable accessibilityRole="button" accessibilityLabel={`Record ${item.category_name} expense`} disabled={busy} onPress={onRecord} style={[s.recurringRecordButton, busy && { opacity: 0.5 }]}><Text style={s.recurringRecordText}>{busy ? 'Saving…' : 'Record'}</Text></Pressable>}
    <Pressable accessibilityRole="button" accessibilityLabel={`Stop ${item.category_name} schedule`} onPress={onRemove} style={s.recurringRemove}><Text style={s.categoryRemoveText}>×</Text></Pressable>
  </View>;
}

function RecurringEditor({ visible, editing, amount, setAmount, categoryId, setCategoryId, categories: categoryList, note, setNote, frequency, setFrequency, nextDueDate, onPickDate, currencyCode, onClose, onSave }: {
  visible: boolean; editing: boolean; amount: string; setAmount: (value: string) => void; categoryId: string;
  setCategoryId: (value: string) => void; categories: CategoryRow[]; note: string; setNote: (value: string) => void;
  frequency: RecurrenceFrequency; setFrequency: (value: RecurrenceFrequency) => void; nextDueDate: Date;
  onPickDate: () => void; currencyCode: string; onClose: () => void; onSave: () => void;
}) {
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={s.modalShade}><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.editSheet}>
      <Text style={s.modalTitle}>{editing ? 'Edit recurring expense' : 'New recurring expense'}</Text>
      <Text style={s.fieldLabel}>Amount · {currencyCode}</Text>
      <TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={colors.muted} style={s.budgetInput} accessibilityLabel="Recurring expense amount" />
      <Text style={s.fieldLabel}>Category</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.editCategories}>
        {categoryList.map(category => <Pressable key={category.id} onPress={() => setCategoryId(category.id)} style={[s.categoryPill, categoryId === category.id && s.categorySelected]}><Text style={s.categoryLabel}>{category.emoji} {category.name}</Text></Pressable>)}
      </ScrollView>
      <Text style={s.fieldLabel}>Repeats</Text>
      <View style={s.recurringFrequencyRow}>
        {(['weekly', 'monthly'] as RecurrenceFrequency[]).map(value => <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: frequency === value }} onPress={() => setFrequency(value)} style={[s.recurringFrequencyButton, frequency === value && s.recurringFrequencySelected]}><Text style={[s.recurringFrequencyText, frequency === value && s.recurringFrequencyTextSelected]}>{value === 'weekly' ? 'Weekly' : 'Monthly'}</Text></Pressable>)}
      </View>
      <Text style={s.fieldLabel}>Next due date</Text>
      <Pressable accessibilityRole="button" onPress={onPickDate} style={s.dateEditButton}><Text style={s.dateText}>{nextDueDate.toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric' })}</Text><Text style={s.muted}>Change</Text></Pressable>
      <Text style={s.fieldLabel}>Note · optional</Text>
      <TextInput value={note} onChangeText={setNote} placeholder="e.g. Internet bill" placeholderTextColor={colors.muted} maxLength={140} style={s.noteInput} accessibilityLabel="Recurring expense note" />
      <Text style={s.recurringHint}>Tracky will show this when due. It won’t add to your expenses until you tap Record.</Text>
      <View style={s.categoryEditorActions}><Pressable accessibilityRole="button" onPress={onClose} style={s.cancelAction}><Text style={s.cancelActionText}>Cancel</Text></Pressable><Pressable accessibilityRole="button" onPress={onSave} style={s.primaryButton}><Text style={s.primaryButtonText}>{editing ? 'Save changes' : 'Create schedule'}</Text></Pressable></View>
    </ScrollView></View>
  </Modal>;
}

function ReportOptionToggle({ title, description, value, disabled = false, onChange }: { title: string; description: string; value: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <View style={[s.quickSettingsRow, disabled && { opacity: 0.5 }]}>
    <View style={s.quickSettingsText}><Text style={s.quickSettingsTitle}>{title}</Text><Text style={s.quickSettingsDetail}>{description}</Text></View>
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: value, disabled }} accessibilityLabel={title} disabled={disabled} onPress={() => onChange(!value)} style={[s.lockSwitch, value && s.lockSwitchOn]}><View style={[s.lockSwitchKnob, value && s.lockSwitchKnobOn]} /></Pressable>
  </View>;
}

function CsvRangeModal({ visible, from, setFrom, to, setTo, includeNotes, setIncludeNotes, onClose, onExport }: { visible: boolean; from: string; setFrom: (value: string) => void; to: string; setTo: (value: string) => void; includeNotes: boolean; setIncludeNotes: (value: boolean) => void; onClose: () => void; onExport: () => void }) {
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <View style={s.modalCenterShade}><BlurView intensity={35} tint="dark" style={StyleSheet.absoluteFill} /><View style={s.featureModalCard}>
      <Text style={s.modalTitle}>Export transactions</Text>
      <Text style={s.settingsRowSub}>Choose an inclusive date range and decide whether private notes belong in the file.</Text>
      <Text style={s.fieldLabel}>From · YYYY-MM-DD</Text><TextInput value={from} onChangeText={setFrom} placeholder="2026-01-01" placeholderTextColor={colors.muted} autoCapitalize="none" style={s.budgetInput} accessibilityLabel="Export start date" />
      <Text style={s.fieldLabel}>To · YYYY-MM-DD</Text><TextInput value={to} onChangeText={setTo} placeholder="2026-01-31" placeholderTextColor={colors.muted} autoCapitalize="none" style={s.budgetInput} accessibilityLabel="Export end date" />
      <ReportOptionToggle title="Include notes" description="Notes can contain sensitive details." value={includeNotes} onChange={setIncludeNotes} />
      <View style={s.categoryEditorActions}><Pressable accessibilityRole="button" onPress={onClose} style={s.cancelAction}><Text style={s.cancelActionText}>Cancel</Text></Pressable><Pressable accessibilityRole="button" onPress={onExport} style={s.primaryButton}><Text style={s.primaryButtonText}>Export CSV</Text></Pressable></View>
    </View></View>
  </Modal>;
}

function ReportExportOptionsModal({ visible, format, from, setFrom, through, setThrough, includeTransactions, setIncludeTransactions, includeNotes, setIncludeNotes, onClose, onExport, onDismiss }: {
  visible: boolean;
  format: 'CSV' | 'PDF';
  from: string;
  setFrom: (value: string) => void;
  through: string;
  setThrough: (value: string) => void;
  includeTransactions: boolean;
  setIncludeTransactions: (value: boolean) => void;
  includeNotes: boolean;
  setIncludeNotes: (value: boolean) => void;
  onClose: () => void;
  onExport: () => void;
  onDismiss: () => void;
}) {
  const validRange = isValidReportDateRange(from, through);
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} onDismiss={onDismiss}>
    <View style={s.modalCenterShade}><BlurView pointerEvents="none" intensity={35} tint="dark" style={StyleSheet.absoluteFill} /><ScrollView style={{ width: '100%', maxHeight: '90%' }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingHorizontal: 20, paddingVertical: 24 }} keyboardShouldPersistTaps="always">
      <View style={s.featureModalCard}>
        <Text style={s.modalTitle}>Prepare {format} report</Text>
        <Text style={s.settingsRowSub}>Choose any date range and remove transaction details or notes before sharing.</Text>
        <Text style={s.fieldLabel}>From · YYYY-MM-DD</Text><TextInput value={from} onChangeText={setFrom} placeholder="2026-01-01" placeholderTextColor={colors.muted} autoCapitalize="none" style={s.budgetInput} accessibilityLabel="Report start date" />
        <Text style={s.fieldLabel}>Through · YYYY-MM-DD</Text><TextInput value={through} onChangeText={setThrough} placeholder="2026-01-31" placeholderTextColor={colors.muted} autoCapitalize="none" style={s.budgetInput} accessibilityLabel="Report end date" />
        {!validRange && <Text style={s.categoryShare}>Enter valid dates in YYYY-MM-DD format, with From on or before Through.</Text>}
        <ReportOptionToggle title="Transaction details" description="Include individual transactions after the summaries." value={includeTransactions} onChange={setIncludeTransactions} />
        <ReportOptionToggle title="Notes" description="Notes may contain private information." value={includeNotes} disabled={!includeTransactions} onChange={setIncludeNotes} />
        <View style={s.categoryEditorActions}><Pressable accessibilityRole="button" onPress={onClose} style={s.cancelAction}><Text style={s.cancelActionText}>Cancel</Text></Pressable><Pressable accessibilityRole="button" accessibilityState={{ disabled: !validRange }} disabled={!validRange} onPress={onExport} style={[s.primaryButton, !validRange && { opacity: 0.45 }]}><Text style={s.primaryButtonText}>Share {format}</Text></Pressable></View>
      </View>
    </ScrollView></View>
  </Modal>;
}

function CsvColumnSelector({ label, value, headers, optional, onSelect }: {
  label: string; value: number | undefined; headers: string[]; optional: boolean; onSelect: (column: number | undefined) => void;
}) {
  return <View style={s.csvSelector}>
    <Text style={s.fieldLabel}>{label}</Text>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.csvSelectorOptions}>
      {optional && <Pressable onPress={() => onSelect(undefined)} style={[s.csvColumnOption, value === undefined && s.csvColumnOptionSelected]}><Text style={s.csvColumnOptionText}>Not used</Text></Pressable>}
      {headers.map((header, index) => <Pressable key={`${index}-${header}`} accessibilityRole="button" accessibilityState={{ selected: value === index }} onPress={() => onSelect(index)} style={[s.csvColumnOption, value === index && s.csvColumnOptionSelected]}><Text numberOfLines={1} style={s.csvColumnOptionText}>{header || `Column ${index + 1}`}</Text></Pressable>)}
    </ScrollView>
  </View>;
}

function CsvImportModal({ visible, headers, mapping, onChangeMapping, dateFormat, onChangeDateFormat, records, errors, currencyCode, busy, profiles, onSelectProfile, onSaveProfile, onClose, onImport }: {
  visible: boolean;
  headers: string[];
  mapping: CsvColumnMapping;
  onChangeMapping: (mapping: CsvColumnMapping) => void;
  dateFormat: CsvDateFormat;
  onChangeDateFormat: (format: CsvDateFormat) => void;
  records: ReturnType<typeof mapCsvRows>['records'];
  errors: ReturnType<typeof mapCsvRows>['errors'];
  currencyCode: string;
  busy: boolean;
  profiles: CsvImportProfileRow[];
  onSelectProfile: (profile: CsvImportProfileRow) => void;
  onSaveProfile: (name: string, mapping: CsvColumnMapping, dateFormat: CsvDateFormat) => void;
  onClose: () => void;
  onImport: () => void;
}) {
  const [profileName, setProfileName] = useState('');
  const setColumn = (key: keyof CsvColumnMapping, column: number | undefined) => {
    onChangeMapping({ ...mapping, [key]: column });
  };
  const dateFormats: Array<{ value: CsvDateFormat; label: string }> = [
    { value: 'auto', label: 'Auto / ISO' },
    { value: 'DMY', label: 'Day / Month' },
    { value: 'MDY', label: 'Month / Day' },
    { value: 'YMD', label: 'Year / Month / Day' },
  ];
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={s.modalShade}><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.csvImportSheet}>
      <View style={s.preferenceHeading}><Text style={s.modalTitle}>Import transactions</Text><Pressable accessibilityRole="button" onPress={onClose} style={s.preferenceClose}><Text style={s.preferenceCloseText}>×</Text></Pressable></View>
      <Text style={s.csvImportHelp}>Choose which columns contain your transaction details. No transactions are added until you confirm.</Text>
      <CsvColumnSelector label="Date · required" value={mapping.dateColumn} headers={headers} optional={false} onSelect={column => setColumn('dateColumn', column ?? 0)} />
      <View style={s.csvDateFormats}>{dateFormats.map(option => <Pressable key={option.value} accessibilityRole="button" accessibilityState={{ selected: dateFormat === option.value }} onPress={() => onChangeDateFormat(option.value)} style={[s.csvDateFormat, dateFormat === option.value && s.csvDateFormatSelected]}><Text style={s.csvDateFormatText}>{option.label}</Text></Pressable>)}</View>
      <CsvColumnSelector label="Amount · required" value={mapping.amountColumn} headers={headers} optional={false} onSelect={column => setColumn('amountColumn', column ?? 0)} />
      <CsvColumnSelector label="Category · optional" value={mapping.categoryColumn} headers={headers} optional onSelect={column => setColumn('categoryColumn', column)} />
      <CsvColumnSelector label="Description / note · optional" value={mapping.noteColumn} headers={headers} optional onSelect={column => setColumn('noteColumn', column)} />
      <CsvColumnSelector label="Type · optional" value={mapping.typeColumn} headers={headers} optional onSelect={column => setColumn('typeColumn', column)} />
      <CsvColumnSelector label="Payment method · optional" value={mapping.paymentColumn} headers={headers} optional onSelect={column => setColumn('paymentColumn', column)} />
      <CsvColumnSelector label="Time · optional" value={mapping.timeColumn} headers={headers} optional onSelect={column => setColumn('timeColumn', column)} />
      <View style={s.csvProfiles}>
        <Text style={s.settingsHelper}>Reusable column mappings</Text>
        {profiles.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.csvProfileOptions}>{profiles.map(profile => <Pressable key={profile.id} accessibilityRole="button" onPress={() => onSelectProfile(profile)} style={s.csvProfileOption}><Text numberOfLines={1} style={s.csvProfileOptionText}>{profile.name}</Text></Pressable>)}</ScrollView>}
        <View style={s.csvProfileSaveRow}><TextInput value={profileName} onChangeText={setProfileName} maxLength={40} placeholder="Name this mapping" placeholderTextColor={colors.muted} style={s.csvProfileNameInput} accessibilityLabel="CSV mapping profile name" /><Pressable accessibilityRole="button" disabled={!profileName.trim() || headers.length === 0} onPress={() => { onSaveProfile(profileName, mapping, dateFormat); setProfileName(''); }} style={[s.csvProfileSaveButton, (!profileName.trim() || headers.length === 0) && s.csvImportDisabled]}><Text style={s.csvProfileSaveText}>Save</Text></Pressable></View>
      </View>
      <View style={s.csvPreviewSummary}>
        <Text style={s.settingsRowTitle}>{records.length} transaction{records.length === 1 ? '' : 's'} ready to import</Text>
        <Text style={s.settingsRowSub}>{errors.length} row{errors.length === 1 ? '' : 's'} will be skipped for invalid data. Duplicates are detected and skipped during import.</Text>
      </View>
      {records.slice(0, 4).map(record => <View key={record.rowNumber} style={s.csvPreviewRow}><Text style={s.csvPreviewMain}>{record.occurredAt.toLocaleDateString()} · {money(record.amountMinor, currencyCode)}{record.kind === 'credit' ? ' · Credit' : ''}</Text><Text numberOfLines={1} style={s.settingsRowSub}>{record.categoryName ?? 'Other'}{record.note ? ` · ${record.note}` : ''}</Text></View>)}
      {errors.slice(0, 3).map(error => <Text key={error.rowNumber} style={s.csvErrorText}>Row {error.rowNumber}: {error.message}</Text>)}
      <View style={s.categoryEditorActions}><Pressable accessibilityRole="button" disabled={busy} onPress={onClose} style={s.cancelAction}><Text style={s.cancelActionText}>Cancel</Text></Pressable><Pressable accessibilityRole="button" disabled={busy || records.length === 0} onPress={onImport} style={[s.primaryButton, (busy || records.length === 0) && s.csvImportDisabled]}><Text style={s.primaryButtonText}>{busy ? 'Importing…' : 'Import'}</Text></Pressable></View>
    </ScrollView></View>
  </Modal>;
}

function FirstRunSetup({ visible, currencyCode, currencyName, budget, onChangeBudget, onChooseCurrency, onComplete, onSkip }: {
  visible: boolean; currencyCode: string; currencyName: string; budget: string; onChangeBudget: (value: string) => void;
  onChooseCurrency: () => void; onComplete: () => void; onSkip: () => void;
}) {
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onSkip}>
    <View style={s.modalCenterShade}><View style={s.firstRunCard}>
      <Text style={s.firstRunEyebrow}>WELCOME TO TRACKY</Text>
      <Text style={s.firstRunTitle}>Make it yours</Text>
      <Text style={s.firstRunDescription}>Choose how amounts display and optionally set a spending budget. Your financial data stays on this device.</Text>
      <Text style={s.fieldLabel}>Currency</Text>
      <Pressable accessibilityRole="button" onPress={onChooseCurrency} style={s.firstRunCurrency}><Text style={s.dateText}>{currencyCode} · {currencyName}</Text><Text style={s.muted}>Change</Text></Pressable>
      <Text style={s.fieldLabel}>Monthly budget · optional</Text>
      <TextInput value={budget} onChangeText={onChangeBudget} keyboardType="decimal-pad" placeholder="Leave blank for no budget" placeholderTextColor={colors.muted} style={s.budgetInput} accessibilityLabel="Optional monthly budget" />
      <Pressable accessibilityRole="button" onPress={onComplete} style={s.primaryButton}><Text style={s.primaryButtonText}>Start tracking</Text></Pressable>
      <Pressable accessibilityRole="button" onPress={onSkip} style={s.firstRunSkip}><Text style={s.muted}>Set up later</Text></Pressable>
    </View></View>
  </Modal>;
}

function QuickLaunchGuide({ visible, guide, onClose }: { visible: boolean; guide: 'shortcut' | 'backTap' | 'siri' | 'widget' | null; onClose: () => void }) {
  const titles = { shortcut: 'Open Tracky with Shortcuts', backTap: 'Set up Back Tap', siri: 'Use a Siri phrase', widget: 'Lock Screen widgets' };
  const descriptions = {
    shortcut: 'In Apple Shortcuts, add a URL action with tracky:///?action=quick-add&amount=125.50, then add Open URLs. Replace the sample amount with an Ask for Input variable for repeated use. Tracky opens a prefilled draft; review it and tap Save.',
    backTap: 'Create a Tracky shortcut using the quick-entry URL, then go to iPhone Settings → Accessibility → Touch → Back Tap, choose Double Tap or Triple Tap, and select your shortcut. Tracky opens a draft for you to review and save.',
    siri: 'Create a Tracky shortcut using the quick-entry URL, then add a Siri phrase in its details. Siri opens a prefilled draft; review the entry and tap Save to record it.',
    widget: 'An iPhone Lock Screen widget needs a separate native WidgetKit extension and iOS build target. An Android home-screen widget also needs a native Android widget target. Neither is implemented. No financial amounts are sent to a widget.',
  };
  const openShortcuts = () => { void Linking.openURL('shortcuts://').catch(() => Alert.alert('Open Shortcuts', 'Open Apple’s Shortcuts app on your iPhone to continue.')); };
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <View style={s.modalCenterShade}><BlurView intensity={42} tint="dark" style={StyleSheet.absoluteFill} /><View style={s.featureModalCard}>
      <Text style={s.modalTitle}>{guide ? titles[guide] : ''}</Text>
      <Text style={s.guideBody}>{guide ? (Platform.OS === 'ios' ? descriptions[guide] : 'This setup applies to iPhone. Tracky still runs offline on Android, but Android-specific shortcuts and widgets are separate native features. ' + descriptions[guide]) : ''}</Text>
      {guide !== 'widget' && Platform.OS === 'ios' && <Pressable accessibilityRole="button" onPress={openShortcuts} style={s.guideOpenButton}><Text style={s.guideOpenText}>Open Shortcuts</Text></Pressable>}
      <Pressable accessibilityRole="button" onPress={onClose} style={s.cancelAction}><Text style={s.cancelActionText}>Done</Text></Pressable>
    </View></View>
  </Modal>;
}

function CategorySettingsRow({ category, items, cycle, currencyCode, index, count, onEdit, onRemove, onMove }: { category: CategoryRow; items: ExpenseRow[]; cycle: { start: Date; end: Date }; currencyCode: string; index: number; count: number; onEdit: () => void; onRemove: () => void; onMove: (from: number, to: number) => void }) {
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dy) > 8,
    onPanResponderRelease: (_, gesture) => onMove(index, Math.max(0, Math.min(count - 1, index + Math.round(gesture.dy / 76)))),
    onPanResponderTerminate: () => undefined,
  }), [index, count, onMove]);
  const spent = filteredTotal(items.filter(item => item.category_id === category.id && new Date(item.occurred_at) >= cycle.start && new Date(item.occurred_at) < cycle.end));
  const progress = category.monthly_budget_minor ? Math.min(1, Math.max(0, spent / category.monthly_budget_minor)) : 0;
  return <View style={s.categorySettingRow}>
    <Pressable accessibilityRole="button" onPress={onEdit} style={s.categorySettingMain}><Text style={s.categorySettingEmoji}>{category.emoji}</Text><View style={s.categorySettingText}><Text style={s.categorySettingName}>{category.name}</Text>{category.monthly_budget_minor != null && <><Text style={s.categorySettingBudget}>{money(spent, currencyCode)} of {money(category.monthly_budget_minor, currencyCode)}</Text><View style={s.progressTrack}><View style={[s.progressFill, progress >= 1 && s.progressOver, { width: `${progress * 100}%` }]} /></View></>}</View></Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={`Hide ${category.name} category`} onPress={onRemove} style={s.categoryRemove}><Text style={s.categoryRemoveText}>×</Text></Pressable>
    <View accessible accessibilityRole="adjustable" accessibilityLabel={`Reorder ${category.name}`} {...responder.panHandlers} style={s.categoryDragHandle}><Text style={s.categoryDragText}>≡</Text></View>
  </View>;
}

function SettingsRow({ title, value, onPress }: { title: string; value: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={s.settingsRow}><View style={s.settingsRowText}><Text style={s.settingsRowTitle}>{title}</Text><Text style={s.settingsRowValue}>{value}</Text></View><Text style={s.settingsChevron}>›</Text></Pressable>;
}

function CategoryEditor({ visible, item, name, setName, emoji, setEmoji, budget, setBudget, currencyCode, onClose, onSave }: { visible: boolean; item: CategoryRow | null; name: string; setName: (value: string) => void; emoji: string; setEmoji: (value: string) => void; budget: string; setBudget: (value: string) => void; currencyCode: string; onClose: () => void; onSave: () => void }) {
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <View style={s.modalCenterShade}><View style={s.categoryEditorCard}>
      <Text style={s.modalTitle}>{item ? 'Edit Category' : 'Add Category'}</Text>
      <Text style={s.fieldLabel}>Category name</Text>
      <TextInput value={name} onChangeText={setName} placeholder="e.g. Coffee" placeholderTextColor={colors.muted} maxLength={24} style={s.budgetInput} accessibilityLabel="Category name" />
      <Text style={s.fieldLabel}>Emoji</Text>
      <TextInput value={emoji} onChangeText={setEmoji} placeholder="📦" maxLength={8} style={[s.budgetInput, s.emojiInput]} accessibilityLabel="Category emoji" />
      <Text style={s.fieldLabel}>Monthly category limit · {currencyCode} · optional</Text>
      <TextInput value={budget} onChangeText={setBudget} keyboardType="decimal-pad" placeholder="Leave blank for no limit" placeholderTextColor={colors.muted} style={s.budgetInput} accessibilityLabel="Monthly category budget" />
      <View style={s.categoryEditorActions}><Pressable accessibilityRole="button" onPress={onClose} style={s.cancelAction}><Text style={s.cancelActionText}>Cancel</Text></Pressable><Pressable accessibilityRole="button" onPress={onSave} style={s.primaryButton}><Text style={s.primaryButtonText}>Save</Text></Pressable></View>
    </View></View>
  </Modal>;
}

function SavingsGoalEditor({ visible, editing, title, setTitle, target, setTarget, saved, setSaved, currencyCode, busy, onClose, onSave }: {
  visible: boolean; editing: boolean; title: string; setTitle: (value: string) => void;
  target: string; setTarget: (value: string) => void; saved: string; setSaved: (value: string) => void;
  currencyCode: string; busy: boolean; onClose: () => void; onSave: () => void;
}) {
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={() => { if (!busy) onClose(); }}>
    <View style={s.goalModalShade}><ScrollView style={s.goalModalScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={s.goalModalContentResponsive}>
      <View style={[s.featureModalCard, s.goalModalCard]}>
        <Text style={s.modalTitle}>{editing ? 'Update savings goal' : 'New savings goal'}</Text>
        <Text style={s.fieldLabel}>Goal name</Text>
        <TextInput editable={!busy} value={title} onChangeText={setTitle} placeholder="e.g. Emergency fund" placeholderTextColor={colors.muted} maxLength={40} style={s.budgetInput} accessibilityLabel="Savings goal name" />
        <Text style={s.fieldLabel}>Target amount · {currencyCode}</Text>
        <TextInput editable={!busy} value={target} onChangeText={setTarget} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={colors.muted} style={s.budgetInput} accessibilityLabel="Savings goal target amount" />
        {editing
          ? <Text style={s.settingsRowSub}>Saved so far: {money(amountToMinor(saved), currencyCode)}. Use Add to record a dated contribution.</Text>
          : <><Text style={s.fieldLabel}>Already saved · {currencyCode} · optional</Text><TextInput editable={!busy} value={saved} onChangeText={setSaved} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={colors.muted} style={s.budgetInput} accessibilityLabel="Savings goal amount already saved" /></>}
        <Text style={s.settingsRowSub}>Tracky stores this separately; it won’t add a transaction or change your budget.</Text>
        <View style={s.categoryEditorActions}><Pressable accessibilityRole="button" disabled={busy} onPress={onClose} style={[s.cancelAction, busy && s.csvImportDisabled]}><Text style={s.cancelActionText}>Cancel</Text></Pressable><Pressable accessibilityRole="button" disabled={busy} onPress={onSave} style={[s.primaryButton, busy && s.csvImportDisabled]}><Text style={s.primaryButtonText}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Create goal'}</Text></Pressable></View>
      </View>
    </ScrollView></View>
  </Modal>;
}

function SavingsContributionEditor({ visible, goal, amount, setAmount, date, onPickDate, note, setNote, currencyCode, busy, onClose, onSave }: {
  visible: boolean; goal: SavingsGoalRow | null; amount: string; setAmount: (value: string) => void; date: Date; onPickDate: () => void;
  note: string; setNote: (value: string) => void; currencyCode: string; busy: boolean; onClose: () => void; onSave: () => void;
}) {
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={() => { if (!busy) onClose(); }}>
    <View style={s.goalModalShade}><ScrollView style={s.goalModalScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={s.goalModalContentResponsive}>
      <View style={[s.featureModalCard, s.goalModalCard]}>
        <Text style={s.modalTitle}>Add contribution</Text>
        <Text style={s.settingsRowSub}>{goal?.title ?? 'Savings goal'}</Text>
        <Text style={s.settingsRowSub}>This updates savings progress only; it won’t create an expense or change your budget.</Text>
        <Text style={s.fieldLabel}>Amount · {currencyCode}</Text>
        <TextInput editable={!busy} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={colors.muted} style={s.budgetInput} accessibilityLabel="Contribution amount" />
        <Text style={s.fieldLabel}>Contribution date</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`Choose contribution date, ${date.toLocaleDateString('en', { month: 'long', day: 'numeric', year: 'numeric' })}`} disabled={busy} onPress={onPickDate} style={[s.goalDateButton, busy && s.csvImportDisabled]}><Text style={s.goalDateButtonText}>{date.toLocaleDateString('en', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</Text><Text style={s.goalDateButtonText}>Change ›</Text></Pressable>
        <Text style={s.fieldLabel}>Note · optional</Text>
        <TextInput editable={!busy} value={note} onChangeText={setNote} maxLength={140} placeholder="e.g. Monthly savings" placeholderTextColor={colors.muted} style={s.noteInput} accessibilityLabel="Contribution note" />
        <View style={s.categoryEditorActions}><Pressable accessibilityRole="button" disabled={busy} onPress={onClose} style={[s.cancelAction, busy && s.csvImportDisabled]}><Text style={s.cancelActionText}>Cancel</Text></Pressable><Pressable accessibilityRole="button" disabled={busy} onPress={onSave} style={[s.primaryButton, busy && s.csvImportDisabled]}><Text style={s.primaryButtonText}>{busy ? 'Saving…' : 'Add contribution'}</Text></Pressable></View>
      </View>
    </ScrollView></View>
  </Modal>;
}

function SavingsContributionHistory({ visible, goal, rows, currencyCode, onClose }: { visible: boolean; goal: SavingsGoalRow | null; rows: SavingsContributionRow[]; currencyCode: string; onClose: () => void }) {
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={s.modalCenterShade}><View style={s.contributionHistoryCard}>
      <Text style={s.modalTitle}>{goal?.title ?? 'Goal'} history</Text>
      <Text style={s.settingsRowSub}>Total saved: {money(goal?.saved_minor ?? 0, currencyCode)}</Text>
      <Text style={s.settingsRowSub}>{rows.length} contribution{rows.length === 1 ? '' : 's'} recorded</Text>
      <ScrollView style={s.contributionHistoryList}>
        {rows.length === 0
          ? <Text style={s.categoryEmpty}>No contributions yet. Add one whenever you put money toward this goal.</Text>
          : rows.map(row => <View key={row.id} style={s.contributionHistoryRow}><View style={s.recurringDetails}><Text style={s.quickSettingsTitle}>{row.note || 'Contribution'}</Text><Text style={s.quickSettingsDetail}>{new Date(`${row.contributed_on}T12:00:00`).toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' })}</Text></View><Text style={s.categoryAnalyticsAmount}>+{money(row.amount_minor, currencyCode)}</Text></View>)}
      </ScrollView>
      <Pressable accessibilityRole="button" onPress={onClose} style={s.cancelButton}><Text style={s.muted}>Done</Text></Pressable>
    </View></View>
  </Modal>;
}

function SplitExpenseEditor({ visible, totalMinor, currencyCode, categories: categoryList, parts, onChangePart, onAddPart, onRemovePart, onClose, onSave }: {
  visible: boolean; totalMinor: number; currencyCode: string; categories: CategoryRow[]; parts: SplitPartDraft[];
  onChangePart: (id: string, values: Partial<SplitPartDraft>) => void; onAddPart: () => void; onRemovePart: (id: string) => void;
  onClose: () => void; onSave: () => void;
}) {
  const allocatedMinor = parts.reduce((sum, part) => sum + amountToMinor(part.amount), 0);
  const remainder = totalMinor - allocatedMinor;
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={s.modalCenterShade}><ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.goalModalContent}>
      <View style={s.featureModalCard}>
        <Text style={s.modalTitle}>Split purchase</Text>
        <Text style={s.settingsRowSub}>Total: {money(totalMinor, currencyCode)} · Remaining to allocate: {money(remainder, currencyCode)}</Text>
        {parts.map((part, index) => <View key={part.id} style={s.splitPart}>
          <View style={s.splitPartHeading}><Text style={s.fieldLabel}>Part {index + 1}</Text>{parts.length > 2 && <Pressable accessibilityRole="button" onPress={() => onRemovePart(part.id)}><Text style={s.splitRemoveText}>Remove</Text></Pressable>}</View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.editCategories}>
            {categoryList.map(category => <Pressable key={category.id} accessibilityRole="button" accessibilityState={{ selected: part.categoryId === category.id }} onPress={() => onChangePart(part.id, { categoryId: category.id })} style={[s.categoryPill, part.categoryId === category.id && s.categorySelected]}><Text style={s.categoryLabel}>{category.emoji} {category.name}</Text></Pressable>)}
          </ScrollView>
          <TextInput value={part.amount} onChangeText={value => onChangePart(part.id, { amount: value })} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={colors.muted} style={s.budgetInput} accessibilityLabel={`Split part ${index + 1} amount`} />
        </View>)}
        <Pressable accessibilityRole="button" disabled={parts.length >= 10} onPress={onAddPart} style={[s.splitAddButton, parts.length >= 10 && s.actionDisabled]}><Text style={s.transactionActionText}>＋ Add category part</Text></Pressable>
        <Text style={s.settingsRowSub}>Each part is saved as a categorized expense with the same note, date, and payment method.</Text>
        <View style={s.categoryEditorActions}><Pressable accessibilityRole="button" onPress={onClose} style={s.cancelAction}><Text style={s.cancelActionText}>Cancel</Text></Pressable><Pressable accessibilityRole="button" onPress={onSave} style={s.primaryButton}><Text style={s.primaryButtonText}>Save split</Text></Pressable></View>
      </View>
    </ScrollView></View>
  </Modal>;
}

const currencyOptions = [
  ['LKR', 'Sri Lankan Rupee'], ['USD', 'US Dollar'], ['EUR', 'Euro'], ['GBP', 'British Pound'],
  ['INR', 'Indian Rupee'], ['AUD', 'Australian Dollar'], ['CAD', 'Canadian Dollar'], ['SGD', 'Singapore Dollar'],
] as const;
const currencyNames = Object.fromEntries(currencyOptions) as Record<string, string>;

function PreferencePicker({ visible, kind, selected, onClose, onSelect }: { visible: boolean; kind: 'currency' | 'language' | null; selected: string; onClose: () => void; onSelect: (value: string) => void }) {
  const options = kind === 'currency' ? currencyOptions.map(([code, name]) => [code, `${name} (${code})`] as const) : [['en', 'English'], ['ta', 'தமிழ் · Tamil']] as const;
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={s.modalShade}><View style={s.preferenceSheet}>
      <View style={s.preferenceHeading}><Text style={s.modalTitle}>{kind === 'currency' ? 'Choose currency' : 'Choose language'}</Text><Pressable accessibilityRole="button" onPress={onClose} style={s.preferenceClose}><Text style={s.preferenceCloseText}>×</Text></Pressable></View>
      <ScrollView>{options.map(([value, label]) => <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: selected === value }} onPress={() => onSelect(value)} style={s.preferenceOption}><Text style={s.preferenceOptionText}>{label}</Text><Text style={s.preferenceCheck}>{selected === value ? '✓' : ''}</Text></Pressable>)}</ScrollView>
    </View></View>
  </Modal>;
}

function DonutChart({ categories: categoryItems, total, currencyCode }: { categories: Array<{ id: string; amount: number }>; total: number; currencyCode: string }) {
  const center = 72;
  const radius = 55;
  let angle = -Math.PI / 2;
  const slices = categoryItems.map((category, index) => {
    const sweep = category.amount / Math.max(1, total) * Math.PI * 2;
    const start = angle;
    const end = angle + sweep;
    angle = end;
    if (categoryItems.length === 1) return <Circle key={category.id} cx={center} cy={center} r={radius} fill={chartPalette[index % chartPalette.length]} />;
    const x1 = center + radius * Math.cos(start); const y1 = center + radius * Math.sin(start);
    const x2 = center + radius * Math.cos(end); const y2 = center + radius * Math.sin(end);
    const path = `M ${center} ${center} L ${x1} ${y1} A ${radius} ${radius} 0 ${sweep > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`;
    return <Path key={category.id} d={path} fill={chartPalette[index % chartPalette.length]} stroke="#151517" strokeWidth={1.5} />;
  });
  return <Svg width={144} height={144} viewBox="0 0 144 144" accessibilityLabel="Spending pie chart">
    <Circle cx={center} cy={center} r={radius} fill="#26262B" />{slices}
    <Circle cx={center} cy={center} r={34} fill="#151517" />
    <SvgText x={center} y={center - 4} fill="#8E8E93" fontSize={8} textAnchor="middle">NET SPEND</SvgText>
    <SvgText x={center} y={center + 12} fill="#F5F5F7" fontSize={9} fontWeight="700" textAnchor="middle">{money(total, currencyCode)}</SvgText>
  </Svg>;
}

function AnalyticsScreen({ items, categories: categoryList, recurringTransactions, budget, budgetSpent, currencyCode, onOpenSettings, onEditBudget, onExportCsv, onExportPdf }: { items: ExpenseRow[]; categories: CategoryRow[]; recurringTransactions: RecurringTransactionRow[]; budget: BudgetSettings; budgetSpent: number; currencyCode: string; onOpenSettings: () => void; onEditBudget: () => void; onExportCsv: (report: SpendingReport, options: ReportExportOptions) => void; onExportPdf: (report: SpendingReport, options: ReportExportOptions) => void }) {
  const pendingExport = useRef<{ format: 'CSV' | 'PDF'; report: SpendingReport; options: ReportExportOptions } | null>(null);
  const [period, setPeriod] = useState<SpendingPeriod>('Month');
  const [exportDialogVisible, setExportDialogVisible] = useState(false);
  const [exportFormat, setExportFormat] = useState<'CSV' | 'PDF'>('CSV');
  const [exportFrom, setExportFrom] = useState('');
  const [exportThrough, setExportThrough] = useState('');
  const [includeTransactions, setIncludeTransactions] = useState(true);
  const [includeNotes, setIncludeNotes] = useState(true);
  const [calendarMonth, setCalendarMonth] = useState(new Date());
  const [selectedCalendarDay, setSelectedCalendarDay] = useState(localISODate(new Date()));
  const now = new Date();
  const range = period === 'Month' ? budgetSpendingRange(now, budget.cycleStartDay) : spendingRange(period, now);
  const itemsByDate = useMemo(() => {
    const byDate = new Map<string, ExpenseRow[]>();
    for (const item of items) {
      const date = localISODate(new Date(item.occurred_at));
      const dayItems = byDate.get(date);
      if (dayItems) dayItems.push(item);
      else byDate.set(date, [item]);
    }
    return byDate;
  }, [items]);
  const recurringByDate = useMemo(() => {
    const byDate = new Map<string, RecurringTransactionRow[]>();
    for (const item of recurringTransactions) {
      const dueItems = byDate.get(item.next_due_on);
      if (dueItems) dueItems.push(item);
      else byDate.set(item.next_due_on, [item]);
    }
    return byDate;
  }, [recurringTransactions]);
  const spent = filteredTotal(items.filter(item => {
    const date = new Date(item.occurred_at);
    return date >= range.start && date < range.through;
  }));
  const pace = Math.round(spent * range.periodDays / range.elapsedDays);
  const average = Math.round(spent / range.elapsedDays);
  const income = items.reduce((sum, item) => {
    const date = new Date(item.occurred_at);
    return item.kind === 'income' && date >= range.start && date < range.through ? sum + item.amount_minor : sum;
  }, 0);
  const previousStart = period === 'Month'
    ? budgetCycleFor(new Date(range.start.getTime() - 86400000), budget.cycleStartDay).start
    : new Date(range.start.getTime() - range.periodDays * 86400000);
  const previousThrough = new Date(previousStart);
  previousThrough.setDate(previousThrough.getDate() + range.elapsedDays);
  const previousSpent = filteredTotal(items.filter(item => {
    const occurred = new Date(item.occurred_at);
    return occurred >= previousStart && occurred < previousThrough;
  }));
  const spendingComparison = period === 'Month' ? compareSpendingPeriods(spent, previousSpent) : null;
  const remaining = budget.monthlyBudgetMinor === null ? null : budget.monthlyBudgetMinor - budgetSpent;
  const isOverBudget = remaining !== null && remaining < 0;
  const budgetProgress = budget.monthlyBudgetMinor
    ? Math.min(1, Math.max(0, budgetSpent / budget.monthlyBudgetMinor))
    : 0;
  const budgetUsedPercent = budget.monthlyBudgetMinor
    ? Math.max(0, Math.round(budgetSpent / budget.monthlyBudgetMinor * 100))
    : 0;
  const categoryBreakdown = items.reduce<Array<{ id: string; name: string; emoji: string; amount: number }>>((totals, item) => {
    const date = new Date(item.occurred_at);
    if (date < range.start || date >= range.through || item.kind === 'income') return totals;
    const entry = totals.find(value => value.id === item.category_id);
    const amount = item.kind === 'credit' ? -item.amount_minor : item.amount_minor;
    if (entry) entry.amount += amount;
    else totals.push({ id: item.category_id, name: item.category_name, emoji: item.emoji, amount });
    return totals;
  }, []).filter(category => category.amount > 0).sort((a, b) => b.amount - a.amount);
  const categoryTotal = categoryBreakdown.reduce((sum, category) => sum + category.amount, 0);
  const insight = getSpendingInsight({
    spentMinor: spent,
    projectedMinor: pace,
    budgetMinor: period === 'Month' ? budget.monthlyBudgetMinor : null,
    topCategory: categoryBreakdown[0] ? { name: categoryBreakdown[0].name, amountMinor: categoryBreakdown[0].amount } : null,
  });
  const categoryCycle = budgetCycleFor(now, budget.cycleStartDay);
  const categorySpendById = useMemo(() => {
    const totals = new Map<string, number>();
    const cycleStart = categoryCycle.start.getTime();
    const cycleEnd = categoryCycle.end.getTime();
    for (const item of items) {
      const occurredAt = new Date(item.occurred_at).getTime();
      if (occurredAt < cycleStart || occurredAt >= cycleEnd || item.kind === 'income') continue;
      const amount = item.kind === 'credit' ? -item.amount_minor : item.amount_minor;
      totals.set(item.category_id, (totals.get(item.category_id) ?? 0) + amount);
    }
    return totals;
  }, [items, categoryCycle.start.getTime(), categoryCycle.end.getTime()]);
  const categoryBudgets = categoryList.filter(category => category.monthly_budget_minor !== null).map(category => ({
    category,
    spentMinor: categorySpendById.get(category.id) ?? 0,
  }));
  const monthlyCommitmentMinor = recurringTransactions.reduce((sum, item) => sum + recurringMonthlyEquivalent(item.amount_minor, item.frequency), 0);
  const todayISO = localISODate(now);
  const nextThirtyDays = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30);
  const nextThirtyDaysISO = localISODate(nextThirtyDays);
  const upcomingBills = recurringTransactions.filter(item => item.next_due_on <= nextThirtyDaysISO).slice(0, 5);
  const calendarFirst = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1);
  const calendarDayCount = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0).getDate();
  const calendarOffset = (calendarFirst.getDay() + 6) % 7;
  const calendarCells = Array.from({ length: calendarOffset + calendarDayCount }, (_, index) => {
    if (index < calendarOffset) return null;
    const day = index - calendarOffset + 1;
    const date = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), day);
    const dateISO = localISODate(date);
    const dayItems = itemsByDate.get(dateISO) ?? [];
    const bills = recurringByDate.get(dateISO) ?? [];
    return {
      dateISO,
      day,
      spentMinor: filteredTotal(dayItems),
      incomeMinor: dayItems.filter(item => item.kind === 'income').reduce((sum, item) => sum + item.amount_minor, 0),
      hasSpending: dayItems.some(item => item.kind !== 'income'),
      hasBill: bills.length > 0,
      billsMinor: bills.reduce((sum, item) => sum + item.amount_minor, 0),
    };
  });
  const selectedDayItems = itemsByDate.get(selectedCalendarDay) ?? [];
  const selectedDayBills = recurringByDate.get(selectedCalendarDay) ?? [];
  const selectedDaySpent = filteredTotal(selectedDayItems);
  const selectedDayIncome = selectedDayItems.filter(item => item.kind === 'income').reduce((sum, item) => sum + item.amount_minor, 0);
  const selectedDayBillsTotal = selectedDayBills.reduce((sum, item) => sum + item.amount_minor, 0);
  const selectedDayNet = selectedDayIncome - selectedDaySpent;
  const selectedCalendarDate = new Date(`${selectedCalendarDay}T12:00:00`);
  const reportItems = items.filter(item => { const date = new Date(item.occurred_at); return date >= range.start && date < range.through; });
  const report: SpendingReport = createSpendingReport({
    period,
    from: localISODate(range.start),
    through: localISODate(new Date(range.through.getTime() - 1)),
    currencyCode,
    averageDays: range.elapsedDays,
    projectedMinor: pace,
    budgetMinor: period === 'Month' ? budget.monthlyBudgetMinor : null,
    budgetRemainingMinor: period === 'Month' ? remaining : null,
    transactions: reportItems.map(item => ({
      id: item.id,
      occurredAt: item.occurred_at,
      categoryId: item.kind === 'income' ? 'income' : item.category_id,
      category: item.kind === 'income' ? 'Income' : item.category_name,
      emoji: item.kind === 'income' ? '💰' : item.emoji,
      note: item.note,
      amountMinor: item.amount_minor,
      kind: item.kind,
      paymentMethod: item.payment_method,
    })),
  });
  const openReportExport = (format: 'CSV' | 'PDF') => {
    setExportFormat(format);
    setExportFrom(report.from);
    setExportThrough(report.through);
    setIncludeTransactions(true);
    setIncludeNotes(true);
    setExportDialogVisible(true);
  };
  const startPendingExport = () => {
    const queued = pendingExport.current;
    if (!queued) return;
    pendingExport.current = null;
    const start = () => {
      if (queued.format === 'CSV') onExportCsv(queued.report, queued.options);
      else onExportPdf(queued.report, queued.options);
    };
    if (Platform.OS === 'ios') start();
    else setTimeout(start, 300);
  };
  const exportCustomReport = () => {
    if (!isValidReportDateRange(exportFrom, exportThrough)) return;
    const transactions = items.filter(item => {
      const date = localISODate(new Date(item.occurred_at));
      return date >= exportFrom && date <= exportThrough;
    }).map(item => ({
      id: item.id,
      occurredAt: item.occurred_at,
      categoryId: item.kind === 'income' ? 'income' : item.category_id,
      category: item.kind === 'income' ? 'Income' : item.category_name,
      emoji: item.kind === 'income' ? '💰' : item.emoji,
      note: item.note,
      amountMinor: item.amount_minor,
      kind: item.kind,
      paymentMethod: item.payment_method,
    }));
    const [fromYear, fromMonth, fromDay] = exportFrom.split('-').map(Number);
    const [throughYear, throughMonth, throughDay] = exportThrough.split('-').map(Number);
    const averageDays = (Date.UTC(throughYear, throughMonth - 1, throughDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / 86400000 + 1;
    const customReport = createSpendingReport({
      period: 'Custom',
      from: exportFrom,
      through: exportThrough,
      currencyCode,
      averageDays,
      projectedMinor: null,
      budgetMinor: null,
      budgetRemainingMinor: null,
      transactions,
    });
    const options: ReportExportOptions = { includeTransactions, includeNotes: includeTransactions && includeNotes };
    pendingExport.current = { format: exportFormat, report: customReport, options };
    setExportDialogVisible(false);
    if (Platform.OS !== 'ios') setTimeout(startPendingExport, 350);
  };
  const labels: Record<SpendingPeriod, string> = { Week: 'Spent this week', Month: 'Spent this month', Year: 'Spent this year' };
  return <View style={s.spendingScreen}><ScrollView contentContainerStyle={s.spendingContent}>
    <View style={s.header}><Text style={s.title}>Spending</Text><Pressable accessibilityRole="button" accessibilityLabel="Settings" onPress={onOpenSettings} style={s.settingsButton}><SettingsSlidersIcon /></Pressable></View>
    <View style={s.spendingPeriods}>
      {(['Week', 'Month', 'Year'] as SpendingPeriod[]).map(value => <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: period === value }} onPress={() => setPeriod(value)} style={[s.spendingPeriod, period === value && s.spendingPeriodActiveRefined]}><Text style={[s.spendingPeriodText, period === value && s.spendingPeriodTextActiveRefined]}>{value}</Text></Pressable>)}
    </View>
    <View style={s.spendingCards}>
      <View style={[s.spendingCard, s.spendingCardRefined]}><Text style={[s.spendingCardLabel, s.spendingCardLabelRefined]}>{labels[period]}</Text><Text style={s.spendingCardValue}>{money(spent, currencyCode)}</Text></View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={budget.monthlyBudgetMinor === null ? 'Set monthly budget' : 'Edit monthly budget'}
        accessibilityHint="Opens monthly budget settings"
        onPress={onEditBudget}
        style={({ pressed }) => [s.spendingCard, s.spendingCardRefined, s.budgetDashboardCard, pressed && s.budgetDashboardCardPressed]}
      >
        <View style={s.budgetDashboardHeading}>
          <Text style={s.spendingCardLabelRefined}>Budget left</Text>
          <Text style={s.budgetDashboardShortcut}>›</Text>
        </View>
        <Text numberOfLines={1} adjustsFontSizeToFit style={[s.spendingCardValue, isOverBudget && s.spendingOver]}>{remaining === null ? '—' : money(remaining, currencyCode)}</Text>
        <View
          accessibilityRole="progressbar"
          accessibilityLabel="Monthly budget used"
          accessibilityValue={{ min: 0, max: 100, now: Math.round(budgetProgress * 100) }}
          style={s.budgetProgressTrack}
        >
          <View style={[s.budgetProgressFill, isOverBudget && s.budgetProgressOver, { width: `${budgetProgress * 100}%` }]} />
        </View>
        <Text style={[s.budgetDashboardCaption, isOverBudget && s.spendingOver]}>
          {remaining === null
            ? 'Set a monthly limit in Settings'
            : isOverBudget
              ? `${money(Math.abs(remaining), currencyCode)} over budget · ${budgetUsedPercent}% used`
              : `${budgetUsedPercent}% used this budget cycle`}
        </Text>
      </Pressable>
    </View>
    <View style={s.cashFlowSummary}><View><Text style={s.spendingCardLabelRefined}>Income</Text><Text style={s.cashFlowValue}>{money(income, currencyCode)}</Text></View><View style={s.cashFlowDivider} /><View><Text style={s.spendingCardLabelRefined}>Net cash flow</Text><Text style={[s.cashFlowValue, income - spent < 0 && s.spendingOver]}>{money(income - spent, currencyCode)}</Text></View></View>
    {period === 'Month' && spendingComparison && <Text style={s.comparisonHint}>
      {spendingComparison.direction === 'same' ? 'Spending matches' : `Spending ${spendingComparison.direction === 'up' ? 'up' : 'down'} ${spendingComparison.changePercent}%`} vs the same elapsed days in the previous budget cycle ({money(Math.abs(spendingComparison.differenceMinor), currencyCode)}).
    </Text>}
    <Text style={s.paceLine}>{period === 'Month' ? 'Month-end projection' : `${period} projection`} <Text style={s.paceAmount}>{money(pace, currencyCode)}</Text></Text>
    {remaining !== null && <Text style={[s.projectionHint, remaining < 0 && s.spendingOver]}>{remaining < 0 ? `${money(Math.abs(remaining), currencyCode)} over budget so far` : `${money(remaining, currencyCode)} budget remaining`}</Text>}
    <Text style={s.averageLine}>{money(average, currencyCode)}/day average</Text>
    <View style={s.insightCard}>
      <Text style={s.insightEyebrow}>TRACKY INSIGHT</Text>
      <Text style={s.insightText}>
        {insight.kind === 'no-data' ? 'Add a few transactions to see a spending insight for this period.' :
          insight.kind === 'budget-over' ? `At this pace, you may exceed your budget by ${money(insight.amountMinor, currencyCode)}.` :
            insight.kind === 'top-category' ? `${insight.categoryName} is your top category at ${insight.sharePercent}% of net spending this period.` :
              `Your projected spending for this period is ${money(insight.projectedMinor, currencyCode)}.`}
      </Text>
    </View>
    <View style={s.cashFlowCalendarCard}>
      <View>
        <Text style={s.categoryAnalyticsTitle}>Cash flow calendar</Text>
        <Text style={s.categoryAnalyticsSubtitle}>Select a day to see income, spending, net flow, and planned bills.</Text>
      </View>
      <View style={s.calendarHeader}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous calendar month" onPress={() => { const month = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1); setCalendarMonth(month); setSelectedCalendarDay(localISODate(month)); }} style={s.calendarMonthButtonLarge}><Text style={s.calendarArrow}>‹</Text></Pressable>
        <Text style={s.calendarMonthTitle}>{calendarMonth.toLocaleDateString('en', { month: 'long', year: 'numeric' })}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Next calendar month" onPress={() => { const month = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1); setCalendarMonth(month); setSelectedCalendarDay(localISODate(month)); }} style={s.calendarMonthButtonLarge}><Text style={s.calendarArrow}>›</Text></Pressable>
      </View>
      <View style={s.cashCalendarGrid}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day, index) => <Text key={`calendar-week-${index}`} style={s.weekday}>{day}</Text>)}
        {Array.from({ length: calendarOffset }, (_, index) => <View key={`calendar-empty-${index}`} style={s.calendarCell} />)}
        {calendarCells.filter((cell): cell is NonNullable<typeof cell> => cell !== null).map(cell => <Pressable key={cell.dateISO} accessibilityRole="button" accessibilityState={{ selected: selectedCalendarDay === cell.dateISO }} accessibilityLabel={`${new Date(`${cell.dateISO}T12:00:00`).toLocaleDateString('en', { weekday: 'long', month: 'long', day: 'numeric' })}${cell.hasSpending ? `, net spending ${money(cell.spentMinor, currencyCode)}` : ''}${cell.incomeMinor ? `, income ${money(cell.incomeMinor, currencyCode)}` : ''}${cell.hasBill ? `, scheduled bills ${money(cell.billsMinor, currencyCode)}` : ''}`} onPress={() => setSelectedCalendarDay(cell.dateISO)} style={[s.calendarCell, selectedCalendarDay === cell.dateISO && s.calendarCellSelected, cell.dateISO === todayISO && s.calendarToday]}>
          <Text style={[s.calendarCellText, selectedCalendarDay === cell.dateISO && s.calendarCellTextSelected]}>{cell.day}</Text>
          <View style={s.calendarIndicators}>{cell.hasSpending && <View style={[s.calendarDot, s.calendarSpendDot]} />}{cell.incomeMinor > 0 && <View style={[s.calendarDot, s.calendarIncomeDot]} />}{cell.hasBill && <View style={[s.calendarDot, s.calendarBillDot]} />}</View>
        </Pressable>)}
      </View>
      <View style={s.calendarLegend}>
        <View style={s.calendarLegendEntry}><View style={[s.calendarLegendSwatch, s.calendarSpendDot]} /><Text style={s.calendarLegendText}>Net spending</Text></View>
        <View style={s.calendarLegendEntry}><View style={[s.calendarLegendSwatch, s.calendarIncomeDot]} /><Text style={s.calendarLegendText}>Income</Text></View>
        <View style={s.calendarLegendEntry}><View style={[s.calendarLegendSwatch, s.calendarBillDot]} /><Text style={s.calendarLegendText}>Scheduled bill</Text></View>
      </View>
      <View style={[s.calendarDaySummary, s.calendarDaySummaryPanel]}>
        <View>
          <Text style={s.calendarSummaryEyebrow}>SELECTED DAY</Text>
          <Text style={s.calendarSummaryDate}>{selectedCalendarDate.toLocaleDateString('en', { weekday: 'long', month: 'short', day: 'numeric', year: selectedCalendarDate.getFullYear() === now.getFullYear() ? undefined : 'numeric' })}</Text>
        </View>
        <View style={s.calendarSummaryRows}>
          <View style={s.calendarMetricRow}>
            <View style={s.calendarMetricLabelRow}><View style={[s.calendarLegendSwatch, s.calendarIncomeDot]} /><Text style={s.calendarMetricLabel}>Income</Text></View>
            <Text style={[s.calendarMetricValue, s.calendarIncomeValue]}>{money(selectedDayIncome, currencyCode)}</Text>
          </View>
          <View style={s.calendarMetricRow}>
            <View style={s.calendarMetricLabelRow}><View style={[s.calendarLegendSwatch, s.calendarSpendDot]} /><Text style={s.calendarMetricLabel}>Net spending</Text></View>
            <Text style={[s.calendarMetricValue, selectedDaySpent < 0 ? s.calendarIncomeValue : s.calendarSpendingValue]}>{money(selectedDaySpent, currencyCode)}</Text>
          </View>
          <View style={[s.calendarMetricRow, s.calendarMetricTotal]}>
            <Text style={s.calendarMetricTotalLabel}>Net cash flow</Text>
            <Text style={[s.calendarMetricValue, selectedDayNet < 0 ? s.spendingOver : s.calendarIncomeValue]}>{money(selectedDayNet, currencyCode)}</Text>
          </View>
          <View style={s.calendarMetricRow}>
            <View style={s.calendarMetricLabelRow}><View style={[s.calendarLegendSwatch, s.calendarBillDot]} /><Text style={s.calendarMetricLabel}>Scheduled bills</Text></View>
            <Text style={[s.calendarMetricValue, s.calendarBillValue]}>{selectedDayBills.length ? money(selectedDayBillsTotal, currencyCode) : 'None'}</Text>
          </View>
        </View>
        <Text style={s.calendarSummaryNote}>Net cash flow = income - net spending. Net spending includes refunds as offsets. Scheduled bills are plans and are not included.</Text>
      </View>
    </View>
    {period === 'Month' && categoryBudgets.length > 0 && <View style={s.categoryAnalyticsCard}>
      <View style={s.categoryAnalyticsHeading}><View><Text style={s.categoryAnalyticsTitle}>Category budgets</Text><Text style={s.categoryAnalyticsSubtitle}>Current budget cycle</Text></View><Pressable accessibilityRole="button" onPress={onOpenSettings}><Text style={s.quickSettingsActionText}>Manage ›</Text></Pressable></View>
      {categoryBudgets.map(({ category, spentMinor }) => {
        const limit = category.monthly_budget_minor ?? 0;
        const progress = Math.min(1, Math.max(0, spentMinor / limit));
        const over = spentMinor > limit;
        return <View key={category.id} style={s.categoryAnalyticsRow}>
          <View style={s.categoryAnalyticsLine}><Text style={s.categoryAnalyticsName}>{category.emoji}  {category.name}</Text><Text style={[s.categoryAnalyticsAmount, over && s.spendingOver]}>{money(spentMinor, currencyCode)} / {money(limit, currencyCode)}</Text></View>
          <View style={s.categoryTrack}><View style={[s.categoryFill, over && s.categoryFillOver, { width: `${progress * 100}%` }]} /></View>
          <Text style={s.categoryShare}>{over ? `${money(spentMinor - limit, currencyCode)} over this limit` : `${money(limit - spentMinor, currencyCode)} left`}</Text>
        </View>;
      })}
    </View>}
    {recurringTransactions.length > 0 && <View style={s.categoryAnalyticsCard}>
      <View style={s.categoryAnalyticsHeading}><View><Text style={s.categoryAnalyticsTitle}>Upcoming commitments</Text><Text style={s.categoryAnalyticsSubtitle}>An estimate from your saved schedules</Text></View><Pressable accessibilityRole="button" onPress={onOpenSettings}><Text style={s.quickSettingsActionText}>Manage ›</Text></Pressable></View>
      <View style={s.commitmentSummary}><Text style={s.commitmentLabel}>Estimated monthly total</Text><Text style={s.commitmentAmount}>{money(monthlyCommitmentMinor, currencyCode)}</Text><Text style={s.categoryAnalyticsSubtitle}>Weekly schedules are annualized across 12 months. Nothing is recorded automatically.</Text></View>
      <Text style={s.insightEyebrow}>NEXT DUE</Text>
      {upcomingBills.length === 0
        ? <Text style={s.categoryEmpty}>No scheduled payments are due in the next 30 days.</Text>
        : upcomingBills.map(item => {
          const due = new Date(`${item.next_due_on}T12:00:00`);
          const dueLabel = item.next_due_on < todayISO ? 'Overdue' : item.next_due_on === todayISO ? 'Today' : due.toLocaleDateString('en', { month: 'short', day: 'numeric' });
          return <View key={item.id} style={s.upcomingBillRow}><Text style={s.upcomingBillEmoji}>{item.emoji}</Text><View style={s.recurringDetails}><Text style={s.quickSettingsTitle}>{item.note || item.category_name}</Text><Text style={s.quickSettingsDetail}>{dueLabel} · {item.frequency === 'weekly' ? 'Weekly' : 'Monthly'}</Text></View><Text style={s.categoryAnalyticsAmount}>{money(item.amount_minor, currencyCode)}</Text></View>;
        })}
    </View>}
    <View style={s.reportExportCard}>
      <View style={s.reportExportHeading}><View><Text style={s.reportExportTitle}>Export this summary</Text><Text style={s.reportExportSubtitle}>{period} · {report.from} to {report.through}</Text></View><Text style={s.reportExportIcon}>↗</Text></View>
      <View style={s.reportExportActions}><Pressable accessibilityRole="button" onPress={() => openReportExport('CSV')} style={s.reportExportButton}><Text style={s.reportExportButtonIcon}>▤</Text><Text style={s.reportExportButtonText}>CSV</Text></Pressable><Pressable accessibilityRole="button" onPress={() => openReportExport('PDF')} style={[s.reportExportButton, s.reportPdfButton]}><Text style={s.reportExportButtonIcon}>▧</Text><Text style={s.reportExportButtonText}>PDF report</Text></Pressable></View>
      <Text style={s.reportExportNote}>Choose a custom date range, payment breakdown and the details to share.</Text>
    </View>
    <View style={s.categoryAnalyticsCard}>
      <View style={s.categoryAnalyticsHeading}><View><Text style={s.categoryAnalyticsTitle}>Spending by category</Text><Text style={s.categoryAnalyticsSubtitle}>{period === 'Month' ? 'Current budget cycle' : `This ${period.toLowerCase()}`} · credits offset spending</Text></View></View>
      {categoryBreakdown.length > 0 && <View style={s.analyticsChartsRow}><DonutChart categories={categoryBreakdown} total={categoryTotal} currencyCode={currencyCode} /><View style={s.analyticsLegend}>{categoryBreakdown.slice(0, 4).map((category, index) => <View key={category.id} style={s.analyticsLegendRow}><View style={[s.analyticsLegendDot, { backgroundColor: chartPalette[index % chartPalette.length] }]} /><Text numberOfLines={1} style={s.analyticsLegendName}>{category.name}</Text><Text style={s.analyticsLegendAmount}>{Math.round(category.amount / categoryTotal * 100)}%</Text></View>)}</View></View>}
      {categoryBreakdown.length === 0 ? <Text style={s.categoryEmpty}>No spending recorded for this period.</Text> : categoryBreakdown.map((category, index) => {
        const share = categoryTotal > 0 ? Math.min(1, category.amount / categoryTotal) : 0;
        return <View key={category.id} style={s.categoryAnalyticsRow}>
          <View style={s.categoryAnalyticsLine}><Text style={s.categoryAnalyticsName}>{category.emoji}  {category.name}</Text><Text style={s.categoryAnalyticsAmount}>{money(category.amount, currencyCode)}</Text></View>
          <View style={s.categoryTrack}><View style={[s.categoryFill, { backgroundColor: chartPalette[index % chartPalette.length], width: `${share * 100}%` }]} /></View>
          <Text style={s.categoryShare}>{Math.round(share * 100)}% of categorized spending</Text>
        </View>;
      })}
    </View>
  </ScrollView>
    <ReportExportOptionsModal visible={exportDialogVisible} format={exportFormat} from={exportFrom} setFrom={setExportFrom} through={exportThrough} setThrough={setExportThrough} includeTransactions={includeTransactions} setIncludeTransactions={setIncludeTransactions} includeNotes={includeNotes} setIncludeNotes={setIncludeNotes} onClose={() => setExportDialogVisible(false)} onExport={exportCustomReport} onDismiss={startPendingExport} />
  </View>;
}

function BudgetEditor({ visible, amount, setAmount, cycleDay, setCycleDay, currencyCode, onClose, onSave }: { visible: boolean; amount: string; setAmount: (v: string) => void; cycleDay: string; setCycleDay: (v: string) => void; currencyCode: string; onClose: () => void; onSave: () => void }) {
  const setCycle = (delta: number) => setCycleDay(String(Math.min(31, Math.max(1, (Number.parseInt(cycleDay, 10) || 1) + delta))));
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKeyboardOpen(true));
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboardOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <View style={s.budgetModalBackdrop}><BlurView pointerEvents="none" intensity={28} tint="dark" style={StyleSheet.absoluteFill} /><KeyboardAvoidingView style={s.budgetModalAvoid} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={0}>
    <ScrollView style={s.budgetModalScroll} contentContainerStyle={[s.budgetModalContent, keyboardOpen && s.budgetModalContentKeyboard]} keyboardShouldPersistTaps="always" keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}>
    <BlurView intensity={keyboardOpen ? 70 : 52} tint="dark" style={[s.budgetEditor, s.budgetGlassCard, keyboardOpen && s.budgetEditorFloating]}>
      <Text style={s.modalTitle}>Monthly budget</Text>
      <Text style={s.fieldLabel}>Budget amount · {currencyCode}</Text>
      <TextInput autoFocus value={amount} onChangeText={setAmount} keyboardType="decimal-pad" returnKeyType="done" onSubmitEditing={Keyboard.dismiss} selectionColor={colors.teal} placeholder="Enter amount" placeholderTextColor={colors.muted} style={[s.budgetInput, s.glassInput]} accessibilityLabel={`Monthly budget amount in ${currencyCode}`} />
      <Text style={s.fieldLabel}>Cycle starts on</Text>
      <View style={s.cyclePicker}><Pressable accessibilityRole="button" accessibilityLabel="Earlier cycle day" onPress={() => setCycle(-1)} style={s.cycleButton}><Text style={s.cycleButtonText}>−</Text></Pressable><TextInput value={cycleDay} onChangeText={setCycleDay} keyboardType="number-pad" maxLength={2} returnKeyType="done" onSubmitEditing={Keyboard.dismiss} selectionColor={colors.teal} style={s.cycleInput} accessibilityLabel="Budget cycle start day"/><Text style={s.cycleSuffix}>of each month</Text><Pressable accessibilityRole="button" accessibilityLabel="Later cycle day" onPress={() => setCycle(1)} style={s.cycleButton}><Text style={s.cycleButtonText}>+</Text></Pressable></View>
      {!keyboardOpen && <Text style={s.muted}>For months with fewer days, the cycle starts on that month’s last day.</Text>}
      <View style={s.categoryEditorActions}><Pressable accessibilityRole="button" onPress={onClose} style={s.cancelAction}><Text style={s.cancelActionText}>Cancel</Text></Pressable><Pressable accessibilityRole="button" onPress={onSave} style={s.primaryButton}><Text style={s.primaryButtonText}>Save</Text></Pressable></View>
    </BlurView>
    </ScrollView></KeyboardAvoidingView></View>
  </Modal>;
}

function DatePickerModal({ visible, selected, cursor, setCursor, onClose, onSelect }: { visible: boolean; selected: Date; cursor: Date; setCursor: (d: Date) => void; onClose: () => void; onSelect: (d: Date) => void }) {
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const days = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate();
  const offset = (first.getDay() + 6) % 7;
  return <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
    <View style={s.modalShade}><View style={s.calendarCard}>
      <View style={s.calendarHeader}><Pressable onPress={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}><Text style={s.calendarArrow}>‹</Text></Pressable><Text style={s.modalTitle}>{cursor.toLocaleDateString('en', { month: 'long', year: 'numeric' })}</Text><Pressable onPress={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}><Text style={s.calendarArrow}>›</Text></Pressable></View>
      <View style={s.calendarGrid}>{['M','T','W','T','F','S','S'].map((d, i) => <Text key={`w${i}`} style={s.weekday}>{d}</Text>)}{Array.from({ length: offset }, (_, i) => <View key={`blank${i}`} style={s.calendarDay} />)}{Array.from({ length: days }, (_, i) => { const n = i + 1; const picked = n === selected.getDate() && cursor.getMonth() === selected.getMonth() && cursor.getFullYear() === selected.getFullYear(); return <Pressable key={n} onPress={() => onSelect(new Date(cursor.getFullYear(), cursor.getMonth(), n, 12))} style={[s.calendarDay, picked && s.calendarPicked]}><Text style={s.calendarDayText}>{n}</Text></Pressable>; })}</View>
      <Pressable onPress={onClose} style={s.cancelButton}><Text style={s.muted}>Cancel</Text></Pressable>
    </View></View>
  </Modal>;
}

const s = StyleSheet.create({
      actionDisabled: { opacity: 0.4 },
  wizardFrame: { flex: 1, justifyContent: 'center', gap: 12 }, wizardTop: { minHeight: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, wizardHeading: { gap: 3 }, wizardStepCount: { color: colors.muted, fontSize: 10, fontWeight: '800', letterSpacing: 1.4 }, wizardTitle: { color: colors.text, fontSize: 24, fontWeight: '800' }, wizardOptionsButton: { minHeight: 40, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line }, wizardProgress: { flexDirection: 'row', gap: 6 }, wizardProgressSegment: { flex: 1, height: 4, borderRadius: 3, backgroundColor: '#FFFFFF1A' }, wizardProgressActive: { backgroundColor: colors.teal }, wizardCard: { flex: 1, minHeight: 0, overflow: 'hidden' }, wizardPrompt: { color: colors.text, fontSize: 16, fontWeight: '700' }, amountHero: { alignItems: 'center', gap: 2 }, amountPrompt: { color: colors.muted, fontSize: 16, fontWeight: '600' }, wizardAmount: { color: colors.text, fontSize: 54, fontWeight: '800', textAlign: 'center', fontVariant: ['tabular-nums'] }, dateQuickRow: { flexDirection: 'row', gap: 8 }, dateQuickOption: { flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: '#FFFFFF12' }, dateQuickOptionSelected: { backgroundColor: '#18332F', borderColor: colors.teal }, dateQuickText: { color: colors.muted, fontSize: 12, fontWeight: '700' }, dateQuickTextSelected: { color: colors.text }, wizardDivider: { height: StyleSheet.hairlineWidth, backgroundColor: '#FFFFFF20' }, wizardHelp: { color: colors.muted, fontSize: 13 },   categoryGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, paddingVertical: 2 }, categoryGridOption: { width: '48%', minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 12, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: '#FFFFFF12' }, categoryGridOptionSelected: { backgroundColor: '#18332F', borderColor: colors.teal }, categoryGridEmoji: { fontSize: 20 }, categoryGridLabel: { flex: 1, color: colors.text, fontSize: 13, fontWeight: '700' }, categoryGridLabelSelected: { color: colors.teal }, categoryGridCheck: { color: colors.teal, fontSize: 15, fontWeight: '800' }, categoryGridAddButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 15, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.teal, backgroundColor: '#153B381C' }, categoryGridAddIcon: { color: colors.teal, fontSize: 19, fontWeight: '700' }, categoryGridAddLabel: { color: colors.teal, fontSize: 13, fontWeight: '700' }, wizardNavigation: { minHeight: 52, flexDirection: 'row', gap: 10 }, wizardBackButton: { minWidth: 90, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 15, backgroundColor: colors.surface }, wizardBackText: { color: colors.text, fontSize: 15, fontWeight: '700' }, wizardNextButton: { flex: 1, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 15, backgroundColor: colors.teal }, wizardNextDisabled: { backgroundColor: '#303238' }, wizardNextText: { color: '#10221E', fontSize: 15, fontWeight: '800' }, wizardNextDisabledText: { color: colors.muted },
          
  addSectionLabel: { color: colors.muted, fontSize: 12, fontWeight: '700' }, addNoteInput: { minHeight: 46, paddingHorizontal: 13, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, color: colors.text, fontSize: 14 }, addNoteInputCompact: { minHeight: 42 },  paymentHint: { color: colors.muted, fontSize: 11 }, addPaymentRow: { gap: 8 }, addPaymentRowVertical: { flexDirection: 'column' }, addPaymentOption: { flex: 1, minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: '#FFFFFF12' }, addPaymentOptionCompact: { minHeight: 46 }, addPaymentOptionVertical: { flex: 0, minHeight: 58, justifyContent: 'flex-start', paddingHorizontal: 14, gap: 12 }, addPaymentIcon: { color: colors.muted, fontSize: 15, fontWeight: '800' }, addPaymentTextGroup: { gap: 2 }, addPaymentText: { color: colors.muted, fontSize: 12, fontWeight: '700' }, addPaymentTextLarge: { fontSize: 14 }, addPaymentDescription: { color: colors.muted, fontSize: 11 }, addPaymentTextSelected: { color: colors.text }, paymentCardActive: { backgroundColor: '#152A45', borderColor: '#4C9AFF' }, paymentCardIcon: { color: '#75B6FF' }, paymentCashActive: { backgroundColor: '#153A2B', borderColor: '#39B978' }, paymentCashIcon: { color: '#59D394' }, paymentOnlineActive: { backgroundColor: '#302443', borderColor: '#A67AF0' }, paymentOnlineIcon: { color: '#C09BFF' },
      
   moreOptionsTitle: { color: colors.teal, fontSize: 13, fontWeight: '700' },  
  favoriteSettingsLabel: { flex: 1, color: colors.text, fontSize: 14, lineHeight: 20 }, favoriteRemoveButton: { width: 42, height: 48, alignItems: 'center', justifyContent: 'center' }, favoriteRemoveText: { color: colors.red, fontSize: 28 },
  settingsSwitchRow: { flexDirection: 'row', alignItems: 'center' },
  goalSettingsRow: { minHeight: 84, flexDirection: 'row', alignItems: 'center', paddingLeft: 14, paddingRight: 6, gap: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF12' }, goalSettingsMain: { flex: 1, minHeight: 76, justifyContent: 'center', gap: 8 }, goalEditTarget: { gap: 7 }, goalActions: { flexDirection: 'row', alignItems: 'center', gap: 8 }, goalActionButton: { minHeight: 34, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 12, backgroundColor: '#FFFFFF0C' }, goalActionText: { color: colors.teal, fontSize: 12, fontWeight: '700' }, goalSettingsLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }, goalPercent: { color: colors.teal, fontSize: 13, fontWeight: '800' }, goalTrack: { height: 7, borderRadius: 8, overflow: 'hidden', backgroundColor: '#FFFFFF12' }, goalFill: { backgroundColor: colors.teal }, goalRemoveButton: { width: 36, height: 40, alignItems: 'center', justifyContent: 'center' }, goalModalContent: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 20 }, contributionHistoryCard: { width: '100%', maxWidth: 440, maxHeight: '80%', backgroundColor: '#202023F2', borderRadius: 26, borderWidth: 1, borderColor: '#FFFFFF22', padding: 22, gap: 14 }, contributionHistoryList: { flexGrow: 0, maxHeight: 400 }, contributionHistoryRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF12' },
  moreOptionsSheet: { backgroundColor: '#202023F2', borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 20, paddingBottom: 28, gap: 14, maxHeight: '82%' }, moreOptionsHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, optionGroup: { gap: 7 }, optionLabel: { color: colors.muted, fontSize: 12, fontWeight: '700' }, moreOptionsDone: { minHeight: 50, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: colors.teal }, moreOptionsDoneText: { color: '#10221E', fontSize: 15, fontWeight: '800' },
   transactionSelectorRow: { minHeight: 42, flexDirection: 'row', gap: 6 }, transactionSelector: { flex: 1, minHeight: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: '#171A20', borderWidth: 1, borderColor: '#FFFFFF12' }, transactionSelectorActive: { backgroundColor: '#153B38', borderColor: colors.teal }, paymentSelectorActive: { backgroundColor: '#22262B', borderColor: '#77B8FF' }, transactionSelectorText: { color: colors.muted, fontSize: 11, fontWeight: '700' }, transactionSelectorTextActive: { color: colors.text }, transactionActionRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-start', gap: 8 }, transactionAction: { minHeight: 40, paddingHorizontal: 12, justifyContent: 'center', alignItems: 'center', borderRadius: 12, backgroundColor: '#FFFFFF0C' }, transactionActionText: { color: colors.teal, fontSize: 12, fontWeight: '700' }, receiptPreview: { width: '100%', height: 180, borderRadius: 16, backgroundColor: '#FFFFFF0C' }, splitPart: { gap: 8, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF18' }, splitPartHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, splitRemoveText: { color: colors.red, fontWeight: '700', padding: 8 }, splitAddButton: { minHeight: 42, justifyContent: 'center', alignItems: 'center', borderRadius: 14, backgroundColor: '#FFFFFF0C' },
  firstRunCard: { width: '100%', maxWidth: 440, backgroundColor: colors.surface, borderRadius: 26, borderWidth: 1, borderColor: '#FFFFFF20', padding: 24, gap: 13 }, firstRunEyebrow: { color: colors.teal, fontSize: 11, letterSpacing: 1.5, fontWeight: '800' }, firstRunTitle: { color: colors.text, fontSize: 28, fontWeight: '800' }, firstRunDescription: { color: colors.muted, fontSize: 14, lineHeight: 21, marginBottom: 4 }, firstRunCurrency: { minHeight: 52, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, backgroundColor: colors.pressed, borderRadius: 14 }, firstRunSkip: { alignSelf: 'center', padding: 12 },
  csvImportSheet: { backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: 30, gap: 12 }, csvImportHelp: { color: colors.muted, fontSize: 14, lineHeight: 20 }, csvSelector: { gap: 6 }, csvSelectorOptions: { gap: 7, paddingVertical: 2 }, csvColumnOption: { maxWidth: 200, minHeight: 38, justifyContent: 'center', paddingHorizontal: 11, borderRadius: 12, backgroundColor: colors.pressed, borderWidth: 1, borderColor: 'transparent' }, csvColumnOptionSelected: { backgroundColor: '#153B38', borderColor: colors.teal }, csvColumnOptionText: { color: colors.text, fontSize: 12, fontWeight: '600' }, csvDateFormats: { flexDirection: 'row', gap: 7 }, csvDateFormat: { flex: 1, minHeight: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: colors.pressed }, csvDateFormatSelected: { backgroundColor: '#153B38', borderWidth: 1, borderColor: colors.teal }, csvDateFormatText: { color: colors.text, fontSize: 11, fontWeight: '600' }, csvProfiles: { gap: 7 }, csvProfileOptions: { gap: 7 }, csvProfileOption: { maxWidth: 180, minHeight: 34, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 12, backgroundColor: '#153B38' }, csvProfileOptionText: { color: colors.teal, fontSize: 12, fontWeight: '700' }, csvProfileSaveRow: { flexDirection: 'row', gap: 8 }, csvProfileNameInput: { flex: 1, minHeight: 42, paddingHorizontal: 12, borderRadius: 12, backgroundColor: colors.pressed, color: colors.text }, csvProfileSaveButton: { minWidth: 66, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: '#153B38' }, csvProfileSaveText: { color: colors.teal, fontWeight: '700' }, csvPreviewSummary: { padding: 13, borderRadius: 15, backgroundColor: '#FFFFFF0A', gap: 4 }, csvPreviewRow: { paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF16', gap: 3 }, csvPreviewMain: { color: colors.text, fontSize: 14, fontWeight: '700' }, csvErrorText: { color: colors.coral, fontSize: 12 }, csvImportDisabled: { opacity: 0.45 },
  settingsHeaderRefined: { minHeight: 82, justifyContent: 'flex-start', paddingHorizontal: 72 },
  spendingCardRefined: { backgroundColor: '#171A20', borderWidth: 1, borderColor: '#FFFFFF12', borderRadius: 22 },
  spendingCardLabelRefined: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  budgetDashboardCard: { minHeight: 142, justifyContent: 'space-between', gap: 10, paddingHorizontal: 12 },
  budgetDashboardCardPressed: { opacity: 0.8, transform: [{ scale: 0.99 }] },
  budgetDashboardHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  budgetDashboardShortcut: { color: colors.teal, fontSize: 24, lineHeight: 26, fontWeight: '500' },
  budgetProgressTrack: { height: 7, borderRadius: 5, overflow: 'hidden', backgroundColor: '#FFFFFF16' },
  budgetProgressFill: { height: '100%', borderRadius: 5, backgroundColor: colors.teal },
  budgetProgressOver: { backgroundColor: colors.red },
  budgetDashboardCaption: { color: colors.muted, fontSize: 11, lineHeight: 15 },
  savingsOverviewCard: { padding: 16, gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF16' },
  savingsOverviewHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  savingsOverviewEyebrow: { color: colors.muted, fontSize: 10, fontWeight: '800', letterSpacing: 1.1 },
  savingsOverviewAmount: { color: colors.text, fontSize: 22, fontWeight: '800', marginTop: 4 },
  savingsOverviewPercent: { color: colors.teal, fontSize: 22, fontWeight: '800' },
  savingsOverviewTrack: { height: 8, borderRadius: 6, overflow: 'hidden', backgroundColor: '#FFFFFF14' },
  savingsOverviewFill: { height: '100%', borderRadius: 6, backgroundColor: colors.teal },
  savingsOverviewFootnote: { color: colors.muted, fontSize: 12, lineHeight: 17 },
  savingsEmptyState: { alignItems: 'center', paddingHorizontal: 22, paddingVertical: 24, gap: 8 },
  savingsEmptyIcon: { color: colors.teal, fontSize: 38, fontWeight: '500' },
  savingsEmptyTitle: { color: colors.text, fontSize: 16, fontWeight: '800' },
  savingsEmptyDescription: { color: colors.muted, fontSize: 13, lineHeight: 19, textAlign: 'center' },
  goalSettingsRowRefined: { minHeight: 0, paddingVertical: 14, paddingHorizontal: 14 },
  goalModalShade: { flex: 1, backgroundColor: '#000B', paddingHorizontal: 20 },
  goalModalScroll: { flex: 1, width: '100%' },
  goalModalContentResponsive: { flexGrow: 1, justifyContent: 'center', alignItems: 'stretch', paddingVertical: 24 },
  goalModalCard: { width: '100%', maxWidth: 440, alignSelf: 'center', flexShrink: 1 },
  goalEditPressed: { opacity: 0.78 },
  goalActionsRefined: { flexWrap: 'wrap' },
  goalTitleGroup: { flex: 1, gap: 3 },
  goalStatus: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  goalStatusComplete: { color: colors.teal },
  goalDateButton: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 13, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  goalDateButtonText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  goalAmountLine: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  goalAmountText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  goalActionPrimary: { minHeight: 44, paddingHorizontal: 10, justifyContent: 'center', borderRadius: 13, backgroundColor: '#153B38', borderWidth: 1, borderColor: '#55D6C244' },
  goalActionPrimaryText: { color: colors.teal, fontSize: 11, fontWeight: '800' },
  goalHistoryButton: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 13, backgroundColor: '#FFFFFF0C' },
  goalRemoveButtonAccessible: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  calendarMonthButtonLarge: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 15, backgroundColor: '#FFFFFF0A' },
  calendarLegendEntry: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  calendarLegendSwatch: { width: 7, height: 7, borderRadius: 4 },
  calendarLegendText: { color: colors.muted, fontSize: 11, fontWeight: '600' },
  calendarDaySummaryPanel: { padding: 14, borderRadius: 16, backgroundColor: '#FFFFFF08', borderWidth: 1, borderColor: '#FFFFFF10' },
  calendarSummaryEyebrow: { color: colors.muted, fontSize: 10, fontWeight: '800', letterSpacing: 1.1 },
  calendarSummaryDate: { color: colors.text, fontSize: 16, fontWeight: '800', marginTop: 3 },
  calendarSummaryRows: { gap: 2 },
  calendarMetricRow: { minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  calendarMetricLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  calendarMetricLabel: { color: colors.muted, fontSize: 13 },
  calendarMetricValue: { color: colors.text, fontSize: 13, fontWeight: '700' },
  calendarIncomeValue: { color: colors.teal },
  calendarSpendingValue: { color: '#F3A46F' },
  calendarBillValue: { color: '#77B8FF' },
  calendarMetricTotal: { minHeight: 40, marginTop: 4, paddingTop: 7, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#FFFFFF20' },
  calendarMetricTotalLabel: { color: colors.text, fontSize: 14, fontWeight: '800' },
  calendarSummaryNote: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: 2 },
  spendingPeriodActiveRefined: { backgroundColor: colors.teal, borderWidth: 1, borderColor: '#98F2DE' },
  spendingPeriodTextActiveRefined: { color: '#10221E', fontWeight: '800' },
  reportExportCard: { marginTop: 18, padding: 16, borderRadius: 20, backgroundColor: '#151517E8', borderWidth: 1, borderColor: '#FFFFFF18', gap: 13 }, reportExportHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, reportExportTitle: { color: colors.text, fontSize: 15, fontWeight: '800' }, reportExportSubtitle: { color: colors.muted, fontSize: 12, marginTop: 3 }, reportExportIcon: { color: colors.teal, fontSize: 22 }, reportExportActions: { flexDirection: 'row', gap: 10 }, reportExportButton: { flex: 1, minHeight: 48, borderRadius: 15, backgroundColor: '#FFFFFF0C', borderWidth: 1, borderColor: '#FFFFFF1A', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }, reportPdfButton: { backgroundColor: '#173A36', borderColor: '#55D6C244' }, reportExportButtonIcon: { color: colors.teal, fontSize: 18 }, reportExportButtonText: { color: colors.text, fontSize: 14, fontWeight: '700' }, reportExportNote: { color: colors.muted, fontSize: 11, lineHeight: 16 }, analyticsChartsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingVertical: 4 }, analyticsLegend: { flex: 1, gap: 12 }, analyticsLegendRow: { flexDirection: 'row', alignItems: 'center', gap: 6 }, analyticsLegendDot: { width: 8, height: 8, borderRadius: 5 }, analyticsLegendName: { flex: 1, color: colors.muted, fontSize: 12 }, analyticsLegendAmount: { color: colors.text, fontSize: 12, fontWeight: '700' },
  cashFlowSummary: { marginTop: 14, padding: 16, borderRadius: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', backgroundColor: '#151517E8', borderWidth: 1, borderColor: '#FFFFFF18' }, cashFlowValue: { color: colors.teal, fontSize: 17, fontWeight: '800', marginTop: 5 }, cashFlowDivider: { height: 34, width: StyleSheet.hairlineWidth, backgroundColor: '#FFFFFF28' }, comparisonHint: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 9 },
  cashFlowCalendarCard: { marginTop: 18, padding: 16, borderRadius: 20, backgroundColor: '#151517E8', borderWidth: 1, borderColor: '#FFFFFF18', gap: 12 }, calendarMonthButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 13, backgroundColor: '#FFFFFF0A' }, calendarMonthTitle: { flex: 1, color: colors.text, fontSize: 16, fontWeight: '800', textAlign: 'center' }, cashCalendarGrid: { flexDirection: 'row', flexWrap: 'wrap' }, calendarCell: { width: '14.2857%', height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 11, gap: 2 }, calendarCellSelected: { backgroundColor: '#153B38' }, calendarToday: { borderWidth: 1, borderColor: colors.teal }, calendarCellText: { color: colors.text, fontSize: 12 }, calendarCellTextSelected: { fontWeight: '800' }, calendarIndicators: { height: 5, flexDirection: 'row', gap: 2 }, calendarDot: { width: 4, height: 4, borderRadius: 2 }, calendarSpendDot: { backgroundColor: '#F3A46F' }, calendarIncomeDot: { backgroundColor: colors.teal }, calendarBillDot: { backgroundColor: '#77B8FF' }, calendarLegend: { flexDirection: 'row', justifyContent: 'center', gap: 14 }, calendarLegendItem: { color: colors.muted, fontSize: 10 }, calendarDaySummary: { paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#FFFFFF20', gap: 4 }, calendarSummaryValue: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  insightCard: { marginTop: 16, padding: 16, borderRadius: 18, backgroundColor: '#15302D', borderWidth: 1, borderColor: '#55D6C233', gap: 7 }, insightEyebrow: { color: colors.teal, fontSize: 10, fontWeight: '800', letterSpacing: 1.2 }, insightText: { color: colors.text, fontSize: 14, lineHeight: 21 }, categoryFillOver: { backgroundColor: colors.red }, commitmentSummary: { padding: 14, borderRadius: 16, backgroundColor: '#FFFFFF09', gap: 5 }, commitmentLabel: { color: colors.muted, fontSize: 12 }, commitmentAmount: { color: colors.text, fontSize: 22, fontWeight: '800' }, upcomingBillRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF12' }, upcomingBillEmoji: { width: 30, textAlign: 'center', fontSize: 21 },
  spendingContent: { paddingBottom: 28 }, projectionHint: { color: colors.muted, fontSize: 14, marginTop: 4 }, spendingOver: { color: colors.red }, categoryAnalyticsCard: { marginTop: 24, padding: 18, borderRadius: 22, backgroundColor: '#151517E8', borderWidth: 1, borderColor: '#FFFFFF18', gap: 18 }, categoryAnalyticsHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF20' }, categoryAnalyticsTitle: { color: colors.text, fontSize: 17, fontWeight: '800' }, categoryAnalyticsSubtitle: { color: colors.muted, fontSize: 12, marginTop: 4 },  categoryAnalyticsRow: { gap: 7 }, categoryAnalyticsLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }, categoryAnalyticsName: { color: colors.text, fontSize: 15, fontWeight: '600', flex: 1 }, categoryAnalyticsAmount: { color: colors.text, fontSize: 14, fontWeight: '700' }, categoryTrack: { height: 7, borderRadius: 8, overflow: 'hidden', backgroundColor: '#FFFFFF12' }, categoryFill: { height: '100%', borderRadius: 8, backgroundColor: colors.teal }, categoryShare: { color: colors.muted, fontSize: 11 }, categoryEmpty: { color: colors.muted, fontSize: 14, paddingVertical: 8 },
  budgetModalBackdrop: { flex: 1, backgroundColor: '#000B' }, budgetModalAvoid: { flex: 1 }, budgetModalScroll: { flex: 1 }, budgetModalContent: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 24 }, budgetModalContentKeyboard: { justifyContent: 'flex-end', paddingTop: 8, paddingBottom: 12 }, budgetGlassCard: { width: '100%', maxWidth: 460, backgroundColor: '#222226D9', borderWidth: 1, borderColor: '#FFFFFF26', borderRadius: 28, padding: 22, paddingBottom: 20, overflow: 'hidden' }, budgetEditorFloating: { borderRadius: 24, padding: 18, paddingBottom: 16 }, glassInput: { backgroundColor: '#FFFFFF0C', borderColor: '#FFFFFF20', borderRadius: 16 },
  securityRowText: { flex: 1, gap: 5, paddingRight: 12 }, lockSwitch: { width: 52, height: 32, borderRadius: 18, padding: 3, backgroundColor: '#39393D', justifyContent: 'center' }, lockSwitchOn: { backgroundColor: colors.teal }, lockSwitchKnob: { width: 26, height: 26, borderRadius: 14, backgroundColor: '#FFFFFF' }, lockSwitchKnobOn: { alignSelf: 'flex-end' },
  quickActionsCard: { backgroundColor: '#151517D9', borderRadius: 20, borderWidth: 1, borderColor: '#FFFFFF17', overflow: 'hidden' }, quickSettingsRow: { minHeight: 72, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF12' }, quickSettingsIcon: { width: 32, fontSize: 20, textAlign: 'center', color: colors.teal }, quickSettingsText: { flex: 1, gap: 3 }, quickSettingsTitle: { color: colors.text, fontSize: 15, fontWeight: '700' }, quickSettingsDetail: { color: colors.muted, fontSize: 12, lineHeight: 17 }, quickSettingsAction: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 16, backgroundColor: '#29C9B022' }, quickSettingsActionText: { color: colors.teal, fontSize: 12, fontWeight: '700' }, profileSettingsBlock: { paddingTop: 12 }, profileSettingsRow: { minHeight: 50, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF12' }, clearDataRow: { minHeight: 58, paddingHorizontal: 16, justifyContent: 'center' }, clearDataText: { color: colors.red, fontWeight: '700', fontSize: 15 },
  recurringEmpty: { color: colors.muted, fontSize: 14, lineHeight: 20, paddingHorizontal: 16, paddingVertical: 18 }, recurringRow: { minHeight: 76, flexDirection: 'row', alignItems: 'center', paddingLeft: 12, paddingRight: 8, gap: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#FFFFFF12' }, recurringMain: { flex: 1, minHeight: 70, flexDirection: 'row', alignItems: 'center', gap: 10 }, recurringDetails: { flex: 1, gap: 4 }, recurringRecordButton: { minHeight: 40, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 14, backgroundColor: '#29C9B022' }, recurringRecordText: { color: colors.teal, fontWeight: '800', fontSize: 13 }, recurringRemove: { width: 38, height: 48, justifyContent: 'center', alignItems: 'center' }, recurringFrequencyRow: { flexDirection: 'row', gap: 10 }, recurringFrequencyButton: { flex: 1, minHeight: 46, justifyContent: 'center', alignItems: 'center', borderRadius: 14, backgroundColor: colors.pressed }, recurringFrequencySelected: { backgroundColor: '#FFFFFF' }, recurringFrequencyText: { color: colors.muted, fontWeight: '700' }, recurringFrequencyTextSelected: { color: '#111111' }, recurringHint: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  featureModalCard: { width: '100%', maxWidth: 440, backgroundColor: '#202023F2', borderRadius: 26, borderWidth: 1, borderColor: '#FFFFFF22', padding: 22, gap: 14, overflow: 'hidden' }, guideBody: { color: colors.muted, fontSize: 15, lineHeight: 23 }, guideOpenButton: { minHeight: 52, justifyContent: 'center', alignItems: 'center', borderRadius: 15, backgroundColor: '#153B38', borderWidth: 1, borderColor: '#29C9B044' }, guideOpenText: { color: colors.teal, fontWeight: '700', fontSize: 16 }, lockOverlay: { ...StyleSheet.absoluteFill, zIndex: 99, justifyContent: 'center', alignItems: 'center', padding: 28, backgroundColor: '#0008' }, lockCard: { width: '100%', maxWidth: 360, padding: 26, borderRadius: 28, backgroundColor: '#202023F2', borderWidth: 1, borderColor: '#FFFFFF24', alignItems: 'center', gap: 12, overflow: 'hidden' }, lockIcon: { color: colors.teal, fontSize: 46 }, lockTitle: { color: colors.text, fontSize: 23, fontWeight: '800' }, lockSubtitle: { color: colors.muted, fontSize: 14, textAlign: 'center', lineHeight: 21 }, unlockButton: { minHeight: 52, alignSelf: 'stretch', justifyContent: 'center', alignItems: 'center', borderRadius: 16, backgroundColor: '#FFFFFF', marginTop: 8 }, unlockButtonText: { color: '#111111', fontWeight: '800', fontSize: 16 },
  safe: { flex: 1, backgroundColor: colors.background }, keyboardFrame: { flex: 1 }, content: { flex: 1 },
  tapFixed: { flex: 1, justifyContent: 'space-between', overflow: 'hidden' },  
        
  
  
  
   categoryPill: { backgroundColor: colors.surface, paddingVertical: 10, paddingHorizontal: 15, borderRadius: 17, borderWidth: 1, borderColor: colors.line },
  categorySelected: { backgroundColor: '#18332F', borderColor: '#4FAE9B' }, categoryLabel: { color: colors.text, fontSize: 15, fontWeight: '700' },
     dateText: { color: colors.text, fontSize: 14, fontWeight: '600' },
        
  keypad: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between' }, key: { width: '31%', height: 80, borderRadius: 23, backgroundColor: '#191C22', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#FFFFFF12', shadowColor: '#000000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.2, shadowRadius: 8, elevation: 3 }, keyPressed: { backgroundColor: '#153B38', borderColor: colors.teal, transform: [{ scale: 0.96 }] }, keySpecial: { backgroundColor: '#202329' }, keyText: { color: colors.text, fontSize: 39, fontWeight: '600', fontVariant: ['tabular-nums'] },
     
  tabBar: { height: 70, marginHorizontal: 16, marginBottom: 7, borderRadius: 28, backgroundColor: '#15171CDB', borderWidth: 1, borderColor: '#FFFFFF1A', flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', overflow: 'hidden' }, tabButton: { flex: 1, height: 58, marginHorizontal: 4, borderRadius: 23, alignItems: 'center', justifyContent: 'center', gap: 3 }, tabButtonActive: { backgroundColor: '#FFFFFF10' }, tabText: { color: colors.muted, fontSize: 11, fontWeight: '600' }, selectedTab: { color: colors.teal, fontWeight: '800' },
  header: { minHeight: 82, paddingHorizontal: 24, flexDirection: 'row', justifyContent: 'flex-start', alignItems: 'center' }, title: { color: colors.text, fontWeight: '800', fontSize: 31, letterSpacing: -0.5 }, settingsButton: { position: 'absolute', right: 18, width: 46, height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 23, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line }, slidersIcon: { width: 24, gap: 8 }, sliderTrack: { width: 24, height: 2, backgroundColor: colors.text, borderRadius: 1 }, sliderKnob: { position: 'absolute', top: -3, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.teal },
  searchBox: { minHeight: 52, marginHorizontal: 20, marginBottom: 8, paddingLeft: 16, paddingRight: 6, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: 17, borderWidth: 1, borderColor: colors.line }, searchInput: { flex: 1, minHeight: 50, color: colors.text, fontSize: 16, paddingVertical: 0 }, searchClear: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' }, searchClearText: { color: colors.muted, fontSize: 26, lineHeight: 30 },
  filterScroller: { flexGrow: 0, flexShrink: 0, height: 62 }, filters: { paddingHorizontal: 20, gap: 9, paddingBottom: 15 }, filterPill: { height: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface, paddingHorizontal: 17, borderRadius: 15, borderWidth: 1, borderColor: colors.line }, filterActive: { backgroundColor: colors.teal, borderColor: colors.teal }, filterText: { color: colors.muted, fontSize: 14, fontWeight: '700' }, filterTextActive: { color: '#10221E' },
  historyList: { flex: 1 }, historyContent: { paddingHorizontal: 18, paddingBottom: 12 }, dayHeader: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 12, marginTop: 6 }, dayLabel: { color: colors.muted, fontSize: 13, letterSpacing: 1 }, daySum: { color: colors.muted, fontSize: 14 },
  expenseRowWrap: { minHeight: 82, overflow: 'hidden', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line }, rowActions: { position: 'absolute', right: 0, top: 0, bottom: 0, width: ROW_ACTIONS_WIDTH, flexDirection: 'row' }, rowAction: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 82 }, editAction: { backgroundColor: '#315783' }, deleteAction: { backgroundColor: colors.red }, restoreAction: { backgroundColor: '#28786B' }, rowActionText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' }, expenseContent: { minHeight: 82, width: '100%', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, gap: 12, backgroundColor: colors.background }, emojiTile: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center' }, rowEmoji: { fontSize: 27 }, rowDetails: { flex: 1, gap: 3 }, rowTitle: { color: colors.text, fontSize: 16, fontWeight: '700' }, rowSubtitle: { color: colors.muted, fontSize: 14 }, rowAmount: { alignItems: 'flex-end', gap: 4 }, amountLine: { color: colors.text, fontSize: 16, fontWeight: '800' },
  totalBar: { backgroundColor: colors.navigation, paddingVertical: 14, paddingHorizontal: 20, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line }, totalLabel: { color: colors.muted, fontSize: 16, fontWeight: '700' }, totalValue: { color: colors.text, fontSize: 22, fontWeight: '800' }, empty: { alignItems: 'center', paddingTop: 70, gap: 8 }, emptyTitle: { color: colors.text, fontWeight: '700', fontSize: 17 }, muted: { color: colors.muted, fontSize: 14 },
  spendingScreen: { flex: 1, paddingHorizontal: 28, backgroundColor: colors.background }, spendingPeriods: { flexDirection: 'row', gap: 10, marginTop: 0, marginBottom: 22 }, spendingPeriod: { flex: 1, minHeight: 60, borderRadius: 32, backgroundColor: colors.surface, justifyContent: 'center', alignItems: 'center' },  spendingPeriodText: { color: colors.muted, fontSize: 16, fontWeight: '600' },  spendingCards: { flexDirection: 'row', gap: 16 }, spendingCard: { flex: 1, minHeight: 102, borderRadius: 19, backgroundColor: '#111111', paddingHorizontal: 18, paddingVertical: 16, justifyContent: 'center', gap: 8 }, spendingCardLabel: { color: '#55555A', fontSize: 14 }, spendingCardValue: { color: colors.text, fontSize: 24, lineHeight: 30, fontWeight: '800' }, paceLine: { color: colors.text, fontSize: 16, marginTop: 14 }, paceAmount: { color: colors.teal, fontWeight: '700' }, averageLine: { color: colors.muted, fontSize: 15, marginTop: 3 },
  settingsScreen: { flex: 1, backgroundColor: colors.background }, settingsHeader: { minHeight: 76, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }, settingsBack: { position: 'absolute', left: 18, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, settingsBackText: { color: colors.text, fontSize: 36, lineHeight: 40 }, settingsContent: { paddingHorizontal: 22, paddingBottom: 32 }, settingsSectionTitle: { color: colors.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1.4, marginTop: 12, marginBottom: 8 }, settingsSectionSpaced: { marginTop: 30 }, settingsHelper: { color: colors.muted, fontSize: 14, marginBottom: 12 }, settingsRow: { minHeight: 68, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, paddingVertical: 10 }, settingsRowText: { gap: 4 }, settingsRowTitle: { color: colors.text, fontSize: 16, fontWeight: '600' }, settingsRowValue: { color: colors.muted, fontSize: 14 }, settingsChevron: { color: colors.muted, fontSize: 25, paddingHorizontal: 8 }, settingsInfoRow: { backgroundColor: colors.surface, borderRadius: 16, padding: 16, gap: 8, marginTop: 4 }, settingsRowSub: { color: colors.muted, fontSize: 14, lineHeight: 20 }, settingsFootnote: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 18 }, categorySettingsCard: { backgroundColor: '#111111', borderRadius: 20, overflow: 'hidden' }, categorySettingRow: { minHeight: 76, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line, paddingLeft: 16, paddingRight: 14 }, categorySettingMain: { minHeight: 76, flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14 }, categorySettingEmoji: { width: 34, textAlign: 'center', fontSize: 25 }, categorySettingText: { flex: 1, gap: 4 }, categorySettingName: { color: colors.text, fontSize: 16, fontWeight: '700' }, categorySettingBudget: { color: colors.muted, fontSize: 12 }, categoryRemove: { width: 48, height: 54, justifyContent: 'center', alignItems: 'center' }, categoryRemoveText: { color: colors.red, fontSize: 29, lineHeight: 32 }, categoryDragHandle: { width: 42, height: 56, justifyContent: 'center', alignItems: 'center' }, categoryDragText: { color: colors.muted, fontSize: 25, fontWeight: '700' }, addCategoryButton: { minHeight: 64, justifyContent: 'center', alignItems: 'center' }, addCategoryText: { color: colors.text, fontSize: 16, fontWeight: '700' },      preferenceSheet: { backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 22, paddingTop: 18, paddingBottom: 28, maxHeight: '78%' }, preferenceHeading: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }, preferenceClose: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }, preferenceCloseText: { color: colors.muted, fontSize: 28 }, preferenceOption: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line }, preferenceOptionText: { color: colors.text, fontSize: 15 }, preferenceCheck: { color: colors.teal, fontSize: 18, fontWeight: '700', paddingHorizontal: 6 },
         progressTrack: { height: 10, backgroundColor: colors.pressed, borderRadius: 6, overflow: 'hidden' }, progressFill: { height: '100%', backgroundColor: colors.teal, borderRadius: 6 }, progressOver: { backgroundColor: colors.red }, 
  modalShade: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#0009' }, modalCenterShade: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#000B', padding: 20 }, categoryEditorCard: { width: '100%', maxWidth: 440, backgroundColor: colors.surface, borderRadius: 24, padding: 22, gap: 10 }, categoryEditorActions: { flexDirection: 'row', gap: 10, marginTop: 8 }, cancelAction: { flex: 1, minHeight: 52, backgroundColor: colors.pressed, borderRadius: 14, justifyContent: 'center', alignItems: 'center' }, cancelActionText: { color: colors.text, fontWeight: '700' }, emojiInput: { width: 90, fontSize: 23, textAlign: 'center' }, calendarCard: { backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22, paddingBottom: 28 }, calendarHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }, modalTitle: { color: colors.text, fontSize: 19, fontWeight: '700' }, calendarArrow: { color: colors.text, fontSize: 32, paddingHorizontal: 10 }, calendarGrid: { flexDirection: 'row', flexWrap: 'wrap' }, weekday: { color: colors.muted, width: '14.285%', textAlign: 'center', paddingVertical: 10 }, calendarDay: { width: '14.285%', height: 44, alignItems: 'center', justifyContent: 'center' }, calendarDayText: { color: colors.text, fontSize: 15 }, calendarPicked: { backgroundColor: colors.coral, borderRadius: 22 }, cancelButton: { alignSelf: 'center', padding: 14 },  noteInput: { color: colors.text, borderWidth: 1, borderColor: colors.pressed, borderRadius: 12, padding: 14, minHeight: 52 }, primaryButton: { backgroundColor: '#FFFFFF', padding: 14, borderRadius: 14, alignItems: 'center' }, primaryButtonText: { color: '#111111', fontSize: 16, fontWeight: '700' },
  budgetEditor: { backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, paddingBottom: 28, gap: 14 }, fieldLabel: { color: colors.text, fontSize: 14, fontWeight: '700', marginTop: 4 }, budgetInput: { color: colors.text, borderWidth: 1, borderColor: colors.pressed, borderRadius: 14, padding: 14, minHeight: 52, fontSize: 18 }, cyclePicker: { flexDirection: 'row', alignItems: 'center', gap: 10 }, cycleButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 15, backgroundColor: colors.pressed }, cycleButtonText: { color: colors.text, fontSize: 24 }, cycleInput: { width: 52, height: 44, borderRadius: 12, backgroundColor: colors.pressed, color: colors.text, textAlign: 'center', fontSize: 17 }, cycleSuffix: { flex: 1, color: colors.muted }, editSheet: { backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, paddingBottom: 30, gap: 12 }, editCategories: { gap: 8, paddingVertical: 2 }, dateEditButton: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, borderRadius: 14, backgroundColor: colors.pressed }, archiveButton: { borderColor: colors.red, borderWidth: 1, padding: 13, borderRadius: 14, alignItems: 'center' }, archiveButtonText: { color: colors.red, fontWeight: '700' }, undoBar: { position: 'absolute', bottom: 80, left: 16, right: 16, minHeight: 52, borderRadius: 14, backgroundColor: '#29292C', paddingHorizontal: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, undoText: { color: colors.text, fontSize: 14 }, undoAction: { color: '#7BC7FF', fontWeight: '800', padding: 8 },
});
