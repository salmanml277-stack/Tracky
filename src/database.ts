import type { SQLiteDatabase } from 'expo-sqlite';
import { categories } from './theme';
import { nextRecurringDate, type CsvColumnMapping, type CsvDateFormat, type PaymentMethod, type RecurrenceFrequency, type TransactionKind } from './domain';

export async function initializeDatabase(db: SQLiteDatabase) {
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      emoji TEXT NOT NULL,
      color TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      monthly_budget_minor INTEGER
    );
    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY NOT NULL,
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      category_id TEXT NOT NULL REFERENCES categories(id),
      note TEXT,
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'credit', 'income')),
      payment_method TEXT NOT NULL DEFAULT 'other' CHECK (payment_method IN ('cash', 'card', 'bank', 'other')),
      receipt_uri TEXT,
      split_group_id TEXT,
      archived_at TEXT,
      deleted_at TEXT
    );
    CREATE TABLE IF NOT EXISTS recurring_transactions (
      id TEXT PRIMARY KEY NOT NULL,
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      category_id TEXT NOT NULL REFERENCES categories(id),
      note TEXT,
      frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'monthly')),
      next_due_on TEXT NOT NULL,
      anchor_day INTEGER NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS quick_favorites (
      id TEXT PRIMARY KEY NOT NULL,
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      category_id TEXT NOT NULL REFERENCES categories(id),
      note TEXT,
      kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'credit', 'income')),
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS savings_goals (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      target_minor INTEGER NOT NULL CHECK (target_minor > 0),
      saved_minor INTEGER NOT NULL DEFAULT 0 CHECK (saved_minor >= 0),
      deadline_on TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS savings_contributions (
      id TEXT PRIMARY KEY NOT NULL,
      goal_id TEXT NOT NULL REFERENCES savings_goals(id) ON DELETE CASCADE,
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      contributed_on TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS csv_import_profiles (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      headers_signature TEXT NOT NULL UNIQUE,
      headers_json TEXT NOT NULL,
      mapping_json TEXT NOT NULL,
      date_format TEXT NOT NULL CHECK (date_format IN ('auto', 'YMD', 'DMY', 'MDY')),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS expenses_occurred_at_idx ON expenses(occurred_at DESC);
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT
    );
  `);
  const favoriteSchema = await db.getFirstAsync<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'quick_favorites'`);
  if (favoriteSchema?.sql && !favoriteSchema.sql.includes("'income'")) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`
        CREATE TABLE quick_favorites_new (
          id TEXT PRIMARY KEY NOT NULL,
          amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
          category_id TEXT NOT NULL REFERENCES categories(id),
          note TEXT,
          kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'credit', 'income')),
          created_at TEXT NOT NULL
        );
        INSERT INTO quick_favorites_new (id, amount_minor, category_id, note, kind, created_at)
          SELECT id, amount_minor, category_id, note, kind, created_at FROM quick_favorites;
        DROP TABLE quick_favorites;
        ALTER TABLE quick_favorites_new RENAME TO quick_favorites;
      `);
    });
  }
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(expenses)');
  const existingColumns = new Set(columns.map(column => column.name));
  if (!existingColumns.has('archived_at')) await db.execAsync('ALTER TABLE expenses ADD COLUMN archived_at TEXT');
  if (!existingColumns.has('deleted_at')) await db.execAsync('ALTER TABLE expenses ADD COLUMN deleted_at TEXT');
  const expenseSchema = await db.getFirstAsync<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'expenses'`);
  if (expenseSchema?.sql && !expenseSchema.sql.includes("'income'")) {
    const copiedColumns = [
      'id', 'amount_minor', 'category_id', 'note', 'occurred_at', 'created_at', 'kind',
      ...(existingColumns.has('payment_method') ? ['payment_method'] : []),
      ...(existingColumns.has('receipt_uri') ? ['receipt_uri'] : []),
      ...(existingColumns.has('split_group_id') ? ['split_group_id'] : []),
      'archived_at', 'deleted_at',
    ];
    await db.withTransactionAsync(async () => {
      await db.execAsync(`
        CREATE TABLE expenses_new (
          id TEXT PRIMARY KEY NOT NULL,
          amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
          category_id TEXT NOT NULL REFERENCES categories(id),
          note TEXT,
          occurred_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'credit', 'income')),
          payment_method TEXT NOT NULL DEFAULT 'other' CHECK (payment_method IN ('cash', 'card', 'bank', 'other')),
          receipt_uri TEXT,
          split_group_id TEXT,
          archived_at TEXT,
          deleted_at TEXT
        );
      `);
      const columns = copiedColumns.join(', ');
      await db.execAsync(`INSERT INTO expenses_new (${columns}) SELECT ${columns} FROM expenses`);
      await db.execAsync('DROP TABLE expenses; ALTER TABLE expenses_new RENAME TO expenses;');
    });
  }
  const migratedExpenseColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(expenses)');
  const migratedExpenseColumnNames = new Set(migratedExpenseColumns.map(column => column.name));
  if (!migratedExpenseColumnNames.has('payment_method')) await db.execAsync(`ALTER TABLE expenses ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'other' CHECK (payment_method IN ('cash', 'card', 'bank', 'other'))`);
  if (!migratedExpenseColumnNames.has('receipt_uri')) await db.execAsync('ALTER TABLE expenses ADD COLUMN receipt_uri TEXT');
  if (!migratedExpenseColumnNames.has('split_group_id')) await db.execAsync('ALTER TABLE expenses ADD COLUMN split_group_id TEXT');
  await db.execAsync('CREATE INDEX IF NOT EXISTS expenses_occurred_at_idx ON expenses(occurred_at DESC)');
  const categoryColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(categories)');
  const existingCategoryColumns = new Set(categoryColumns.map(column => column.name));
  if (!existingCategoryColumns.has('is_active')) await db.execAsync('ALTER TABLE categories ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1');
  if (!existingCategoryColumns.has('monthly_budget_minor')) await db.execAsync('ALTER TABLE categories ADD COLUMN monthly_budget_minor INTEGER');
  for (const [sortOrder, category] of categories.entries()) {
    await db.runAsync(
      `INSERT OR IGNORE INTO categories (id, name, emoji, color, sort_order, is_default)
       VALUES (?, ?, ?, ?, ?, 1)`,
      category.id, category.name, category.emoji, category.color, sortOrder,
    );
  }
  const existingProfile = await db.getFirstAsync<{ configured: number }>(`
    SELECT CASE WHEN EXISTS (SELECT 1 FROM settings) OR EXISTS (SELECT 1 FROM expenses)
      OR EXISTS (SELECT 1 FROM recurring_transactions) THEN 1 ELSE 0 END AS configured
  `);
  await db.runAsync(
    `INSERT OR IGNORE INTO settings (key, value) VALUES ('currency_code', 'LKR')`,
  );
  await db.runAsync(
    `INSERT OR IGNORE INTO settings (key, value) VALUES ('budget_cycle_start_day', '1')`,
  );
  await db.runAsync(`INSERT OR IGNORE INTO settings (key, value) VALUES ('language_code', 'en')`);
  await db.runAsync(`INSERT OR IGNORE INTO settings (key, value) VALUES ('start_screen', 'Tap')`);
  await db.runAsync(`INSERT OR IGNORE INTO settings (key, value) VALUES ('app_lock_enabled', 'false')`);
  await db.runAsync(`INSERT OR IGNORE INTO settings (key, value) VALUES ('onboarding_completed', ?)`, existingProfile?.configured ? 'true' : 'false');
  await db.runAsync(`INSERT OR IGNORE INTO settings (key, value) VALUES ('reminders_enabled', 'false')`);
}

export type AppPreferences = { currencyCode: string; languageCode: 'en' | 'ta'; startScreen: 'History' | 'Tap' | 'Analytics'; appLockEnabled: boolean; onboardingCompleted: boolean; remindersEnabled: boolean };

export async function getAppPreferences(db: SQLiteDatabase): Promise<AppPreferences> {
  const rows = await db.getAllAsync<{ key: string; value: string | null }>(
    `SELECT key, value FROM settings WHERE key IN ('currency_code', 'language_code', 'start_screen', 'app_lock_enabled', 'onboarding_completed', 'reminders_enabled')`,
  );
  const values = new Map(rows.map(row => [row.key, row.value]));
  const currencyCode = values.get('currency_code') ?? 'LKR';
  const languageCode = values.get('language_code') === 'ta' ? 'ta' : 'en';
  const startScreenValue = values.get('start_screen');
  const startScreen = startScreenValue === 'History' || startScreenValue === 'Analytics' ? startScreenValue : 'Tap';
  return {
    currencyCode,
    languageCode,
    startScreen,
    appLockEnabled: values.get('app_lock_enabled') === 'true',
    onboardingCompleted: values.get('onboarding_completed') === 'true',
    remindersEnabled: values.get('reminders_enabled') === 'true',
  };
}

export async function saveAppPreferences(db: SQLiteDatabase, preferences: AppPreferences) {
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `INSERT INTO settings (key, value) VALUES ('currency_code', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`, preferences.currencyCode,
    );
    await db.runAsync(
      `INSERT INTO settings (key, value) VALUES ('language_code', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`, preferences.languageCode,
    );
    await db.runAsync(
      `INSERT INTO settings (key, value) VALUES ('start_screen', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`, preferences.startScreen,
    );
    await db.runAsync(
      `INSERT INTO settings (key, value) VALUES ('app_lock_enabled', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(preferences.appLockEnabled),
    );
    await db.runAsync(
      `INSERT INTO settings (key, value) VALUES ('onboarding_completed', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(preferences.onboardingCompleted),
    );
    await db.runAsync(
      `INSERT INTO settings (key, value) VALUES ('reminders_enabled', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(preferences.remindersEnabled),
    );
  });
}

export type CategoryRow = { id: string; name: string; emoji: string; color: string; sort_order: number; is_default: number; is_active: number; monthly_budget_minor: number | null };

export function getCategories(db: SQLiteDatabase) {
  return db.getAllAsync<CategoryRow>(`SELECT id, name, emoji, color, sort_order, is_default, is_active, monthly_budget_minor FROM categories WHERE is_active = 1 ORDER BY sort_order, name`);
}

export async function saveCategory(db: SQLiteDatabase, input: { id?: string; name: string; emoji: string; color: string; monthlyBudgetMinor: number | null }) {
  if (input.id) {
    await db.runAsync(`UPDATE categories SET name = ?, emoji = ?, color = ?, monthly_budget_minor = ? WHERE id = ? AND is_active = 1`, input.name.trim(), input.emoji.trim() || '📦', input.color, input.monthlyBudgetMinor, input.id);
    return input.id;
  }
  const row = await db.getFirstAsync<{ next_order: number }>(`SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM categories`);
  const id = `custom-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  await db.runAsync(`INSERT INTO categories (id, name, emoji, color, sort_order, is_default, is_active, monthly_budget_minor) VALUES (?, ?, ?, ?, ?, 0, 1, ?)`, id, input.name.trim(), input.emoji.trim() || '📦', input.color, row?.next_order ?? 0, input.monthlyBudgetMinor);
  return id;
}

export async function archiveCategory(db: SQLiteDatabase, id: string) {
  await db.runAsync(`UPDATE categories SET is_active = 0 WHERE id = ?`, id);
}

export async function saveCategoryOrder(db: SQLiteDatabase, orderedIds: string[]) {
  await db.withTransactionAsync(async () => {
    for (const [sortOrder, id] of orderedIds.entries()) {
      await db.runAsync(`UPDATE categories SET sort_order = ? WHERE id = ? AND is_active = 1`, sortOrder, id);
    }
  });
}

export type LocalBackup = {
  format: 'tracky-local-backup';
  version: 1;
  createdAt: string;
  data: {
    categories: Array<{ id: string; name: string; emoji: string; color: string; sort_order: number; is_default: number; is_active: number; monthly_budget_minor: number | null }>;
    expenses: Array<{ id: string; amount_minor: number; category_id: string; note: string | null; occurred_at: string; created_at: string; kind: TransactionKind; payment_method?: PaymentMethod; split_group_id?: string | null; archived_at: string | null; deleted_at: string | null }>;
    recurring_transactions?: Array<{ id: string; amount_minor: number; category_id: string; note: string | null; frequency: RecurrenceFrequency; next_due_on: string; anchor_day: number; created_at: string }>;
    quick_favorites?: Array<{ id: string; amount_minor: number; category_id: string; note: string | null; kind: 'expense' | 'credit' | 'income'; created_at: string }>;
    savings_goals?: Array<{ id: string; title: string; target_minor: number; saved_minor: number; deadline_on: string | null; created_at: string }>;
    savings_contributions?: Array<{ id: string; goal_id: string; amount_minor: number; contributed_on: string; note: string | null; created_at: string }>;
    csv_import_profiles?: Array<{ id: string; name: string; headers_signature: string; headers_json: string; mapping_json: string; date_format: CsvDateFormat; created_at: string }>;
    settings: Array<{ key: string; value: string | null }>;
  };
};

export async function createLocalBackup(db: SQLiteDatabase): Promise<LocalBackup> {
  const [backupCategories, expenses, recurringTransactions, quickFavorites, savingsGoals, savingsContributions, csvImportProfiles, settings] = await Promise.all([
    db.getAllAsync<LocalBackup['data']['categories'][number]>(`SELECT id, name, emoji, color, sort_order, is_default, is_active, monthly_budget_minor FROM categories ORDER BY sort_order`),
    db.getAllAsync<LocalBackup['data']['expenses'][number]>(`SELECT id, amount_minor, category_id, note, occurred_at, created_at, kind, payment_method, split_group_id, archived_at, deleted_at FROM expenses ORDER BY occurred_at DESC`),
    db.getAllAsync<NonNullable<LocalBackup['data']['recurring_transactions']>[number]>(`SELECT id, amount_minor, category_id, note, frequency, next_due_on, anchor_day, created_at FROM recurring_transactions ORDER BY next_due_on`),
    db.getAllAsync<NonNullable<LocalBackup['data']['quick_favorites']>[number]>(`SELECT id, amount_minor, category_id, note, kind, created_at FROM quick_favorites ORDER BY created_at`),
    db.getAllAsync<NonNullable<LocalBackup['data']['savings_goals']>[number]>(`SELECT id, title, target_minor, saved_minor, deadline_on, created_at FROM savings_goals ORDER BY created_at`),
    db.getAllAsync<NonNullable<LocalBackup['data']['savings_contributions']>[number]>(`SELECT id, goal_id, amount_minor, contributed_on, note, created_at FROM savings_contributions ORDER BY contributed_on DESC`),
    db.getAllAsync<NonNullable<LocalBackup['data']['csv_import_profiles']>[number]>(`SELECT id, name, headers_signature, headers_json, mapping_json, date_format, created_at FROM csv_import_profiles ORDER BY name`),
    db.getAllAsync<LocalBackup['data']['settings'][number]>(`SELECT key, value FROM settings WHERE key NOT IN ('app_lock_enabled', 'onboarding_completed', 'reminders_enabled') ORDER BY key`),
  ]);
  return { format: 'tracky-local-backup', version: 1, createdAt: new Date().toISOString(), data: { categories: backupCategories, expenses, recurring_transactions: recurringTransactions, quick_favorites: quickFavorites, savings_goals: savingsGoals, savings_contributions: savingsContributions, csv_import_profiles: csvImportProfiles, settings } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function validateLocalBackup(input: unknown): asserts input is LocalBackup {
  if (!isRecord(input) || input.format !== 'tracky-local-backup' || input.version !== 1 || !isRecord(input.data)) throw new Error('This is not a supported Tracky backup.');
  if (typeof input.createdAt !== 'string' || Number.isNaN(Date.parse(input.createdAt))) throw new Error('The backup date is invalid.');
  const { categories: backupCategories, expenses, recurring_transactions: recurringTransactions, quick_favorites: quickFavorites, savings_goals: savingsGoals, savings_contributions: savingsContributions, csv_import_profiles: csvImportProfiles, settings } = input.data;
  if (!Array.isArray(backupCategories) || backupCategories.length === 0 || backupCategories.length > 500 || !Array.isArray(expenses) || expenses.length > 100000 || (recurringTransactions !== undefined && (!Array.isArray(recurringTransactions) || recurringTransactions.length > 1000)) || (quickFavorites !== undefined && (!Array.isArray(quickFavorites) || quickFavorites.length > 100)) || (savingsGoals !== undefined && (!Array.isArray(savingsGoals) || savingsGoals.length > 100)) || (savingsContributions !== undefined && (!Array.isArray(savingsContributions) || savingsContributions.length > 100000)) || (csvImportProfiles !== undefined && (!Array.isArray(csvImportProfiles) || csvImportProfiles.length > 50)) || !Array.isArray(settings) || settings.length > 100) throw new Error('The backup is missing required data or exceeds supported limits.');
  const ids = new Set<string>();
  for (const category of backupCategories) {
    if (!isRecord(category) || typeof category.id !== 'string' || !category.id || typeof category.name !== 'string' || !category.name.trim() || category.name.length > 64 || typeof category.emoji !== 'string' || typeof category.color !== 'string' || typeof category.sort_order !== 'number' || !Number.isInteger(category.sort_order) || typeof category.is_default !== 'number' || ![0, 1].includes(category.is_default) || typeof category.is_active !== 'number' || ![0, 1].includes(category.is_active) || (category.monthly_budget_minor !== null && (typeof category.monthly_budget_minor !== 'number' || !Number.isSafeInteger(category.monthly_budget_minor) || category.monthly_budget_minor <= 0))) throw new Error('A category in the backup is invalid. Nothing was changed.');
    if (ids.has(category.id)) throw new Error('The backup contains duplicate category IDs. Nothing was changed.');
    ids.add(category.id);
  }
  for (const expense of expenses) {
    const validOptionalDate = (value: unknown) => value === null || (typeof value === 'string' && !Number.isNaN(Date.parse(value)));
    if (!isRecord(expense) || typeof expense.id !== 'string' || !expense.id || typeof expense.amount_minor !== 'number' || !Number.isSafeInteger(expense.amount_minor) || expense.amount_minor <= 0 || typeof expense.category_id !== 'string' || !ids.has(expense.category_id) || (expense.kind !== 'expense' && expense.kind !== 'credit' && expense.kind !== 'income') || (expense.payment_method !== undefined && !['cash', 'card', 'bank', 'other'].includes(String(expense.payment_method))) || (expense.split_group_id !== undefined && !(expense.split_group_id === null || (typeof expense.split_group_id === 'string' && expense.split_group_id.length <= 100))) || typeof expense.occurred_at !== 'string' || Number.isNaN(Date.parse(expense.occurred_at)) || typeof expense.created_at !== 'string' || Number.isNaN(Date.parse(expense.created_at)) || !(expense.note === null || (typeof expense.note === 'string' && expense.note.length <= 1000)) || !validOptionalDate(expense.archived_at) || !validOptionalDate(expense.deleted_at)) throw new Error('A transaction in the backup is invalid. Nothing was changed.');
  }
  const recurringIds = new Set<string>();
  for (const rule of recurringTransactions ?? []) {
    if (!isRecord(rule) || typeof rule.id !== 'string' || !rule.id || recurringIds.has(rule.id) || typeof rule.amount_minor !== 'number' || !Number.isSafeInteger(rule.amount_minor) || rule.amount_minor <= 0 || typeof rule.category_id !== 'string' || !ids.has(rule.category_id) || !(rule.note === null || (typeof rule.note === 'string' && rule.note.length <= 140)) || (rule.frequency !== 'weekly' && rule.frequency !== 'monthly') || typeof rule.next_due_on !== 'string' || !isValidLocalDate(rule.next_due_on) || typeof rule.anchor_day !== 'number' || !Number.isInteger(rule.anchor_day) || rule.anchor_day < 1 || rule.anchor_day > 31 || typeof rule.created_at !== 'string' || Number.isNaN(Date.parse(rule.created_at))) throw new Error('A recurring transaction in the backup is invalid. Nothing was changed.');
    recurringIds.add(rule.id);
  }
  const favoriteIds = new Set<string>();
  for (const favorite of quickFavorites ?? []) {
    if (!isRecord(favorite) || typeof favorite.id !== 'string' || !favorite.id || favoriteIds.has(favorite.id) || typeof favorite.amount_minor !== 'number' || !Number.isSafeInteger(favorite.amount_minor) || favorite.amount_minor <= 0 || typeof favorite.category_id !== 'string' || !ids.has(favorite.category_id) || (favorite.kind !== 'expense' && favorite.kind !== 'credit' && favorite.kind !== 'income') || !(favorite.note === null || (typeof favorite.note === 'string' && favorite.note.length <= 140)) || typeof favorite.created_at !== 'string' || Number.isNaN(Date.parse(favorite.created_at))) throw new Error('A quick favorite in the backup is invalid. Nothing was changed.');
    favoriteIds.add(favorite.id);
  }
  const goalIds = new Set<string>();
  for (const goal of savingsGoals ?? []) {
    if (!isRecord(goal) || typeof goal.id !== 'string' || !goal.id || goalIds.has(goal.id) || typeof goal.title !== 'string' || !goal.title.trim() || goal.title.length > 40 || typeof goal.target_minor !== 'number' || !Number.isSafeInteger(goal.target_minor) || goal.target_minor <= 0 || typeof goal.saved_minor !== 'number' || !Number.isSafeInteger(goal.saved_minor) || goal.saved_minor < 0 || !(goal.deadline_on === null || (typeof goal.deadline_on === 'string' && isValidLocalDate(goal.deadline_on))) || typeof goal.created_at !== 'string' || Number.isNaN(Date.parse(goal.created_at))) throw new Error('A savings goal in the backup is invalid. Nothing was changed.');
    goalIds.add(goal.id);
  }
  const contributionIds = new Set<string>();
  for (const contribution of savingsContributions ?? []) {
    if (!isRecord(contribution) || typeof contribution.id !== 'string' || !contribution.id || contributionIds.has(contribution.id) || typeof contribution.goal_id !== 'string' || !goalIds.has(contribution.goal_id) || typeof contribution.amount_minor !== 'number' || !Number.isSafeInteger(contribution.amount_minor) || contribution.amount_minor <= 0 || typeof contribution.contributed_on !== 'string' || !isValidLocalDate(contribution.contributed_on) || !(contribution.note === null || (typeof contribution.note === 'string' && contribution.note.length <= 140)) || typeof contribution.created_at !== 'string' || Number.isNaN(Date.parse(contribution.created_at))) throw new Error('A savings contribution in the backup is invalid. Nothing was changed.');
    contributionIds.add(contribution.id);
  }
  const profileIds = new Set<string>();
  const profileSignatures = new Set<string>();
  for (const profile of csvImportProfiles ?? []) {
    if (!isRecord(profile) || typeof profile.id !== 'string' || !profile.id || profileIds.has(profile.id) || typeof profile.name !== 'string' || !profile.name.trim() || profile.name.length > 40 || typeof profile.headers_signature !== 'string' || !profile.headers_signature || profileSignatures.has(profile.headers_signature) || typeof profile.headers_json !== 'string' || typeof profile.mapping_json !== 'string' || !['auto', 'YMD', 'DMY', 'MDY'].includes(String(profile.date_format)) || typeof profile.created_at !== 'string' || Number.isNaN(Date.parse(profile.created_at))) throw new Error('A CSV import profile in the backup is invalid. Nothing was changed.');
    let headers: unknown;
    let mapping: unknown;
    try { headers = JSON.parse(profile.headers_json); mapping = JSON.parse(profile.mapping_json); } catch { throw new Error('A CSV import profile in the backup is invalid. Nothing was changed.'); }
    if (!Array.isArray(headers) || headers.length < 2 || headers.length > 100 || headers.some(header => typeof header !== 'string') || !isRecord(mapping) || typeof mapping.dateColumn !== 'number' || typeof mapping.amountColumn !== 'number' || !Number.isInteger(mapping.dateColumn) || !Number.isInteger(mapping.amountColumn) || mapping.dateColumn < 0 || mapping.amountColumn < 0 || mapping.dateColumn >= headers.length || mapping.amountColumn >= headers.length) throw new Error('A CSV import profile in the backup is invalid. Nothing was changed.');
    profileIds.add(profile.id);
    profileSignatures.add(profile.headers_signature);
  }
  const allowedSettings = new Set(['currency_code', 'language_code', 'start_screen', 'monthly_budget_minor', 'budget_cycle_start_day', 'onboarding_completed', 'reminders_enabled']);
  for (const setting of settings) {
    if (!isRecord(setting) || typeof setting.key !== 'string' || !allowedSettings.has(setting.key) || !(setting.value === null || typeof setting.value === 'string')) throw new Error('A setting in the backup is invalid. Nothing was changed.');
    if (setting.key === 'language_code' && setting.value !== 'en' && setting.value !== 'ta') throw new Error('The backup language setting is invalid. Nothing was changed.');
    if (setting.key === 'start_screen' && setting.value !== 'History' && setting.value !== 'Tap' && setting.value !== 'Analytics') throw new Error('The backup start screen is invalid. Nothing was changed.');
    if (setting.key === 'budget_cycle_start_day' && (typeof setting.value !== 'string' || !/^(?:[1-9]|[12]\d|3[01])$/.test(setting.value))) throw new Error('The backup budget cycle is invalid. Nothing was changed.');
    if (setting.key === 'monthly_budget_minor' && setting.value !== null && (!/^\d+$/.test(setting.value) || !Number.isSafeInteger(Number(setting.value)) || Number(setting.value) <= 0)) throw new Error('The backup budget amount is invalid. Nothing was changed.');
    if ((setting.key === 'onboarding_completed' || setting.key === 'reminders_enabled') && setting.value !== 'true' && setting.value !== 'false') throw new Error('A backup preference is invalid. Nothing was changed.');
  }
}

export async function restoreLocalBackup(db: SQLiteDatabase, input: unknown) {
  validateLocalBackup(input);
  const localSettings = await db.getAllAsync<{ key: string; value: string | null }>(`SELECT key, value FROM settings WHERE key IN ('app_lock_enabled', 'onboarding_completed', 'reminders_enabled')`);
  const currentLocalSettings = new Map(localSettings.map(setting => [setting.key, setting.value]));
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM recurring_transactions`);
    await db.runAsync(`DELETE FROM quick_favorites`);
    await db.runAsync(`DELETE FROM savings_contributions`);
    await db.runAsync(`DELETE FROM savings_goals`);
    await db.runAsync(`DELETE FROM csv_import_profiles`);
    await db.runAsync(`DELETE FROM expenses`);
    await db.runAsync(`DELETE FROM categories`);
    await db.runAsync(`DELETE FROM settings`);
    for (const category of input.data.categories) await db.runAsync(
      `INSERT INTO categories (id, name, emoji, color, sort_order, is_default, is_active, monthly_budget_minor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      category.id, category.name, category.emoji, category.color, category.sort_order, category.is_default, category.is_active, category.monthly_budget_minor,
    );
    for (const expense of input.data.expenses) await db.runAsync(
      `INSERT INTO expenses (id, amount_minor, category_id, note, occurred_at, created_at, kind, payment_method, receipt_uri, split_group_id, archived_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      expense.id, expense.amount_minor, expense.category_id, expense.note, expense.occurred_at, expense.created_at, expense.kind, expense.payment_method ?? 'other', null, expense.split_group_id ?? null, expense.archived_at, expense.deleted_at,
    );
    for (const rule of input.data.recurring_transactions ?? []) await db.runAsync(
      `INSERT INTO recurring_transactions (id, amount_minor, category_id, note, frequency, next_due_on, anchor_day, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      rule.id, rule.amount_minor, rule.category_id, rule.note, rule.frequency, rule.next_due_on, rule.anchor_day, rule.created_at,
    );
    for (const favorite of input.data.quick_favorites ?? []) await db.runAsync(
      `INSERT INTO quick_favorites (id, amount_minor, category_id, note, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      favorite.id, favorite.amount_minor, favorite.category_id, favorite.note, favorite.kind, favorite.created_at,
    );
    for (const goal of input.data.savings_goals ?? []) await db.runAsync(
      `INSERT INTO savings_goals (id, title, target_minor, saved_minor, deadline_on, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      goal.id, goal.title, goal.target_minor, goal.saved_minor, goal.deadline_on, goal.created_at,
    );
    for (const contribution of input.data.savings_contributions ?? []) await db.runAsync(
      `INSERT INTO savings_contributions (id, goal_id, amount_minor, contributed_on, note, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      contribution.id, contribution.goal_id, contribution.amount_minor, contribution.contributed_on, contribution.note, contribution.created_at,
    );
    for (const profile of input.data.csv_import_profiles ?? []) await db.runAsync(
      `INSERT INTO csv_import_profiles (id, name, headers_signature, headers_json, mapping_json, date_format, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      profile.id, profile.name, profile.headers_signature, profile.headers_json, profile.mapping_json, profile.date_format, profile.created_at,
    );
    for (const setting of input.data.settings) {
      if (setting.key === 'app_lock_enabled' || setting.key === 'onboarding_completed' || setting.key === 'reminders_enabled') continue;
      await db.runAsync(`INSERT INTO settings (key, value) VALUES (?, ?)`, setting.key, setting.value);
    }
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('app_lock_enabled', ?)`, currentLocalSettings.get('app_lock_enabled') ?? 'false');
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('onboarding_completed', ?)`, currentLocalSettings.get('onboarding_completed') ?? 'true');
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('reminders_enabled', ?)`, currentLocalSettings.get('reminders_enabled') ?? 'false');
  });
}

export async function clearAllUserData(db: SQLiteDatabase) {
  await db.withTransactionAsync(async () => {
    await db.runAsync(`DELETE FROM recurring_transactions`);
    await db.runAsync(`DELETE FROM quick_favorites`);
    await db.runAsync(`DELETE FROM savings_contributions`);
    await db.runAsync(`DELETE FROM savings_goals`);
    await db.runAsync(`DELETE FROM csv_import_profiles`);
    await db.runAsync(`DELETE FROM expenses`);
    await db.runAsync(`DELETE FROM categories`);
    await db.runAsync(`DELETE FROM settings`);
    for (const [sortOrder, category] of categories.entries()) await db.runAsync(
      `INSERT INTO categories (id, name, emoji, color, sort_order, is_default, is_active, monthly_budget_minor) VALUES (?, ?, ?, ?, ?, 1, 1, NULL)`,
      category.id, category.name, category.emoji, category.color, sortOrder,
    );
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('currency_code', 'LKR')`);
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('language_code', 'en')`);
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('start_screen', 'Tap')`);
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('budget_cycle_start_day', '1')`);
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('app_lock_enabled', 'false')`);
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('onboarding_completed', 'true')`);
    await db.runAsync(`INSERT INTO settings (key, value) VALUES ('reminders_enabled', 'false')`);
  });
}

export type BudgetSettings = {
  monthlyBudgetMinor: number | null;
  cycleStartDay: number;
};

export async function getBudgetSettings(db: SQLiteDatabase): Promise<BudgetSettings> {
  const rows = await db.getAllAsync<{ key: string; value: string | null }>(
    `SELECT key, value FROM settings WHERE key IN ('monthly_budget_minor', 'budget_cycle_start_day')`,
  );
  const values = new Map(rows.map(row => [row.key, row.value]));
  const budget = Number(values.get('monthly_budget_minor'));
  const cycleStartDay = Number(values.get('budget_cycle_start_day') ?? '1');
  return {
    monthlyBudgetMinor: Number.isSafeInteger(budget) && budget > 0 ? budget : null,
    cycleStartDay: Number.isInteger(cycleStartDay) ? Math.max(1, Math.min(31, cycleStartDay)) : 1,
  };
}

export async function saveBudgetSettings(db: SQLiteDatabase, settings: BudgetSettings) {
  await db.withTransactionAsync(async () => {
    if (settings.monthlyBudgetMinor === null) {
      await db.runAsync(`DELETE FROM settings WHERE key = 'monthly_budget_minor'`);
    } else {
      await db.runAsync(
        `INSERT INTO settings (key, value) VALUES ('monthly_budget_minor', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        String(settings.monthlyBudgetMinor),
      );
    }
    await db.runAsync(
      `INSERT INTO settings (key, value) VALUES ('budget_cycle_start_day', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      String(settings.cycleStartDay),
    );
  });
}

export type SavingsGoalRow = {
  id: string;
  title: string;
  target_minor: number;
  saved_minor: number;
  deadline_on: string | null;
  created_at: string;
};

export function getSavingsGoals(db: SQLiteDatabase) {
  return db.getAllAsync<SavingsGoalRow>(`
    SELECT id, title, target_minor, saved_minor, deadline_on, created_at
    FROM savings_goals
    ORDER BY CASE WHEN deadline_on IS NULL THEN 1 ELSE 0 END, deadline_on, created_at
  `);
}

export async function saveSavingsGoal(
  db: SQLiteDatabase,
  input: { id?: string; title: string; targetMinor: number; savedMinor: number; deadlineOn: string | null },
) {
  const title = input.title.trim();
  if (!title || title.length > 40 || !Number.isSafeInteger(input.targetMinor) || input.targetMinor <= 0 ||
      !Number.isSafeInteger(input.savedMinor) || input.savedMinor < 0 ||
      (input.deadlineOn !== null && !isValidLocalDate(input.deadlineOn))) {
    throw new Error('The savings goal details are invalid.');
  }
  if (input.id) {
    const result = await db.runAsync(
      `UPDATE savings_goals SET title = ?, target_minor = ?, deadline_on = ? WHERE id = ?`,
      title, input.targetMinor, input.deadlineOn, input.id,
    );
    if (result.changes !== 1) throw new Error('This savings goal no longer exists.');
    return input.id;
  }
  const count = await db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM savings_goals`);
  if ((count?.count ?? 0) >= 100) throw new Error('You can save up to 100 savings goals.');
  const id = `goal-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  await db.withTransactionAsync(async () => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    await db.runAsync(
      `INSERT INTO savings_goals (id, title, target_minor, saved_minor, deadline_on, created_at) VALUES (?, ?, ?, 0, ?, ?)`,
      id, title, input.targetMinor, input.deadlineOn, now.toISOString(),
    );
    if (input.savedMinor > 0) {
      await db.runAsync(
        `INSERT INTO savings_contributions (id, goal_id, amount_minor, contributed_on, note, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        `contribution-${id}-initial`, id, input.savedMinor, today, 'Starting balance', now.toISOString(),
      );
      await db.runAsync(`UPDATE savings_goals SET saved_minor = ? WHERE id = ?`, input.savedMinor, id);
    }
  });
  return id;
}

export type SavingsContributionRow = {
  id: string;
  goal_id: string;
  amount_minor: number;
  contributed_on: string;
  note: string | null;
  created_at: string;
};

export function getSavingsContributions(db: SQLiteDatabase, goalId: string) {
  return db.getAllAsync<SavingsContributionRow>(
    `SELECT id, goal_id, amount_minor, contributed_on, note, created_at
     FROM savings_contributions WHERE goal_id = ? ORDER BY contributed_on DESC, created_at DESC`,
    goalId,
  );
}

export async function addSavingsContribution(
  db: SQLiteDatabase,
  input: { goalId: string; amountMinor: number; contributedOn: string; note: string },
) {
  if (!input.goalId || !Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 ||
      !isValidLocalDate(input.contributedOn) || input.note.length > 140) {
    throw new Error('The savings contribution details are invalid.');
  }
  const id = `contribution-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  await db.withTransactionAsync(async () => {
    const goal = await db.getFirstAsync<{ id: string; saved_minor: number }>(
      `SELECT id, saved_minor FROM savings_goals WHERE id = ?`, input.goalId,
    );
    if (!goal) throw new Error('This savings goal no longer exists.');
    const nextSaved = goal.saved_minor + input.amountMinor;
    if (!Number.isSafeInteger(nextSaved)) throw new Error('The total saved amount is too large.');
    await db.runAsync(
      `INSERT INTO savings_contributions (id, goal_id, amount_minor, contributed_on, note, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id, input.goalId, input.amountMinor, input.contributedOn, input.note.trim() || null, new Date().toISOString(),
    );
    await db.runAsync(`UPDATE savings_goals SET saved_minor = ? WHERE id = ?`, nextSaved, input.goalId);
  });
  return id;
}

export async function deleteSavingsGoal(db: SQLiteDatabase, id: string) {
  const result = await db.runAsync(`DELETE FROM savings_goals WHERE id = ?`, id);
  if (result.changes !== 1) throw new Error('This savings goal no longer exists.');
}

export type CsvImportProfileRow = {
  id: string;
  name: string;
  headers: string[];
  mapping: CsvColumnMapping;
  dateFormat: CsvDateFormat;
};

function csvHeadersSignature(headers: string[]) {
  return JSON.stringify(headers.map(header => header.trim().toLocaleLowerCase()));
}

export async function getCsvImportProfiles(db: SQLiteDatabase, headers?: string[]): Promise<CsvImportProfileRow[]> {
  const rows = headers
    ? await db.getAllAsync<{ id: string; name: string; headers_json: string; mapping_json: string; date_format: CsvDateFormat }>(
      `SELECT id, name, headers_json, mapping_json, date_format FROM csv_import_profiles WHERE headers_signature = ? ORDER BY name`,
      csvHeadersSignature(headers),
    )
    : await db.getAllAsync<{ id: string; name: string; headers_json: string; mapping_json: string; date_format: CsvDateFormat }>(
      `SELECT id, name, headers_json, mapping_json, date_format FROM csv_import_profiles ORDER BY name`,
    );
  return rows.map(row => {
    let profileHeaders: unknown;
    let mapping: unknown;
    try { profileHeaders = JSON.parse(row.headers_json); mapping = JSON.parse(row.mapping_json); } catch { throw new Error(`The CSV import profile “${row.name}” is damaged. Delete it and create it again.`); }
    if (!Array.isArray(profileHeaders) || !profileHeaders.every(header => typeof header === 'string') || !isRecord(mapping) ||
        typeof mapping.dateColumn !== 'number' || typeof mapping.amountColumn !== 'number' ||
        !['auto', 'YMD', 'DMY', 'MDY'].includes(row.date_format)) {
      throw new Error(`The CSV import profile “${row.name}” is damaged. Delete it and create it again.`);
    }
    return { id: row.id, name: row.name, headers: profileHeaders, mapping: mapping as CsvColumnMapping, dateFormat: row.date_format };
  });
}

export async function saveCsvImportProfile(
  db: SQLiteDatabase,
  input: { name: string; headers: string[]; mapping: CsvColumnMapping; dateFormat: CsvDateFormat },
) {
  const name = input.name.trim();
  const indexes = [input.mapping.dateColumn, input.mapping.amountColumn, input.mapping.categoryColumn, input.mapping.noteColumn, input.mapping.typeColumn, input.mapping.paymentColumn, input.mapping.timeColumn].filter((value): value is number => value !== undefined);
  if (!name || name.length > 40 || input.headers.length < 2 || input.headers.length > 100 ||
      input.headers.some(header => typeof header !== 'string' || !header.trim()) ||
      indexes.some(index => !Number.isInteger(index) || index < 0 || index >= input.headers.length) ||
      !['auto', 'YMD', 'DMY', 'MDY'].includes(input.dateFormat)) {
    throw new Error('The CSV import profile details are invalid.');
  }
  const signature = csvHeadersSignature(input.headers);
  const existing = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM csv_import_profiles WHERE headers_signature = ?`, signature,
  );
  if (!existing) {
    const count = await db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM csv_import_profiles`);
    if ((count?.count ?? 0) >= 50) throw new Error('You can save up to 50 CSV import profiles.');
  }
  const id = existing?.id ?? `csv-profile-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  await db.runAsync(
    `INSERT INTO csv_import_profiles (id, name, headers_signature, headers_json, mapping_json, date_format, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(headers_signature) DO UPDATE SET name = excluded.name, headers_json = excluded.headers_json,
       mapping_json = excluded.mapping_json, date_format = excluded.date_format`,
    id, name, signature, JSON.stringify(input.headers), JSON.stringify(input.mapping), input.dateFormat, new Date().toISOString(),
  );
  return id;
}

export async function deleteCsvImportProfile(db: SQLiteDatabase, id: string) {
  const result = await db.runAsync(`DELETE FROM csv_import_profiles WHERE id = ?`, id);
  if (result.changes !== 1) throw new Error('This CSV import profile no longer exists.');
}

export type ExpenseRow = {
  id: string;
  amount_minor: number;
  category_id: string;
  category_name: string;
  emoji: string;
  category_color: string;
  note: string | null;
  occurred_at: string;
  kind: TransactionKind;
  payment_method: PaymentMethod;
  receipt_uri: string | null;
  split_group_id: string | null;
};

export type RecurringTransactionRow = {
  id: string;
  amount_minor: number;
  category_id: string;
  category_name: string;
  emoji: string;
  note: string | null;
  frequency: RecurrenceFrequency;
  next_due_on: string;
  anchor_day: number;
};

export type QuickFavoriteRow = {
  id: string;
  amount_minor: number;
  category_id: string;
  category_name: string;
  emoji: string;
  note: string | null;
  kind: TransactionKind;
};

export function getQuickFavorites(db: SQLiteDatabase) {
  return db.getAllAsync<QuickFavoriteRow>(`
    SELECT f.id, f.amount_minor, f.category_id, c.name AS category_name, c.emoji, f.note, f.kind
    FROM quick_favorites f JOIN categories c ON c.id = f.category_id
    WHERE c.is_active = 1
    ORDER BY f.created_at DESC
  `);
}

export async function saveQuickFavorite(
  db: SQLiteDatabase,
  input: { amountMinor: number; categoryId: string; note: string; kind: TransactionKind },
) {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || !input.categoryId || input.note.length > 140 || !['expense', 'credit', 'income'].includes(input.kind)) {
    throw new Error('The quick favorite details are invalid.');
  }
  const count = await db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM quick_favorites`);
  if ((count?.count ?? 0) >= 12) throw new Error('You can save up to 12 quick favorites.');
  const duplicate = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM quick_favorites WHERE amount_minor = ? AND category_id = ? AND note IS ? AND kind = ?`,
    input.amountMinor, input.categoryId, input.note.trim() || null, input.kind,
  );
  if (duplicate) return duplicate.id;
  const id = `favorite-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  await db.runAsync(
    `INSERT INTO quick_favorites (id, amount_minor, category_id, note, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    id, input.amountMinor, input.categoryId, input.note.trim() || null, input.kind, new Date().toISOString(),
  );
  return id;
}

export async function deleteQuickFavorite(db: SQLiteDatabase, id: string) {
  await db.runAsync(`DELETE FROM quick_favorites WHERE id = ?`, id);
}

export async function importCsvExpenses(
  db: SQLiteDatabase,
  records: Array<{ amountMinor: number; categoryName: string | null; note: string; occurredAt: Date; kind: TransactionKind; paymentMethod: PaymentMethod }>,
) {
  if (!Array.isArray(records) || records.length > 10_000) throw new Error('The CSV import exceeds the 10,000 transaction limit.');
  if (records.some(record => !Number.isSafeInteger(record.amountMinor) || record.amountMinor <= 0 || !(record.occurredAt instanceof Date) || Number.isNaN(record.occurredAt.getTime()) || record.note.length > 140 || !['expense', 'credit', 'income'].includes(record.kind) || !['cash', 'card', 'bank', 'other'].includes(record.paymentMethod))) {
    throw new Error('The CSV contains a transaction that Tracky cannot import.');
  }

  const categoriesForImport = await db.getAllAsync<{ id: string; name: string }>(
    `SELECT id, name FROM categories WHERE is_active = 1`,
  );
  if (categoriesForImport.length === 0) throw new Error('Add an active category before importing transactions.');
  const normalizedCategories = new Map(categoriesForImport.map(category => [category.name.trim().toLowerCase(), category.id]));
  const fallbackCategory = normalizedCategories.get('other') ?? categoriesForImport[0].id;
  const existing = await db.getAllAsync<{
    amount_minor: number; category_id: string; note: string | null; occurred_at: string; kind: TransactionKind; payment_method: PaymentMethod;
  }>(`SELECT amount_minor, category_id, note, occurred_at, kind, payment_method FROM expenses`);
  const signature = (input: { amountMinor: number; categoryId: string; note: string | null; occurredAt: Date; kind: TransactionKind; paymentMethod: PaymentMethod }) =>
    [input.amountMinor, input.categoryId, (input.note ?? '').trim().toLowerCase(), Math.floor(input.occurredAt.getTime() / 60_000), input.kind, input.paymentMethod].join('|');
  const seen = new Set(existing.map(item => signature({
    amountMinor: item.amount_minor,
    categoryId: item.category_id,
    note: item.note,
    occurredAt: new Date(item.occurred_at),
    kind: item.kind,
    paymentMethod: item.payment_method,
  })));
  let imported = 0;
  let duplicates = 0;
  const unmatchedCategories = new Set<string>();
  const addedRecords: Array<{ amountMinor: number; occurredAt: Date; kind: TransactionKind }> = [];

  await db.withTransactionAsync(async () => {
    for (const record of records) {
      const importedCategory = record.categoryName?.trim();
      const categoryId = importedCategory
        ? normalizedCategories.get(importedCategory.toLowerCase())
        : undefined;
      if (importedCategory && !categoryId) unmatchedCategories.add(importedCategory);
      const resolvedCategory = categoryId ?? fallbackCategory;
      const key = signature({ ...record, categoryId: resolvedCategory });
      if (seen.has(key)) {
        duplicates += 1;
        continue;
      }
      seen.add(key);
      await db.runAsync(
        `INSERT INTO expenses (id, amount_minor, category_id, note, occurred_at, created_at, kind, payment_method)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        `import-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        record.amountMinor,
        resolvedCategory,
        record.note.trim() || null,
        record.occurredAt.toISOString(),
        new Date().toISOString(),
        record.kind,
        record.paymentMethod,
      );
      imported += 1;
      addedRecords.push({ amountMinor: record.amountMinor, occurredAt: record.occurredAt, kind: record.kind });
    }
  });
  return { imported, duplicates, unmatchedCategories: [...unmatchedCategories], addedRecords };
}

function isValidLocalDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]);
}

export function getRecurringTransactions(db: SQLiteDatabase) {
  return db.getAllAsync<RecurringTransactionRow>(`
    SELECT r.id, r.amount_minor, r.category_id, c.name AS category_name, c.emoji,
      r.note, r.frequency, r.next_due_on, r.anchor_day
    FROM recurring_transactions r JOIN categories c ON c.id = r.category_id
    ORDER BY r.next_due_on, r.created_at
  `);
}

export async function saveRecurringTransaction(
  db: SQLiteDatabase,
  input: { id?: string; amountMinor: number; categoryId: string; note: string; frequency: RecurrenceFrequency; nextDueOn: string; anchorDay: number },
) {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0 || !input.categoryId || !isValidLocalDate(input.nextDueOn) || !Number.isInteger(input.anchorDay) || input.anchorDay < 1 || input.anchorDay > 31 || (input.frequency !== 'weekly' && input.frequency !== 'monthly') || input.note.length > 140) {
    throw new Error('The recurring transaction details are invalid.');
  }
  if (input.id) {
    await db.runAsync(
      `UPDATE recurring_transactions SET amount_minor = ?, category_id = ?, note = ?, frequency = ?, next_due_on = ?, anchor_day = ? WHERE id = ?`,
      input.amountMinor, input.categoryId, input.note.trim() || null, input.frequency, input.nextDueOn, input.anchorDay, input.id,
    );
    return input.id;
  }
  const id = `recurring-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  await db.runAsync(
    `INSERT INTO recurring_transactions (id, amount_minor, category_id, note, frequency, next_due_on, anchor_day, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id, input.amountMinor, input.categoryId, input.note.trim() || null, input.frequency, input.nextDueOn, input.anchorDay, new Date().toISOString(),
  );
  return id;
}

export async function deleteRecurringTransaction(db: SQLiteDatabase, id: string) {
  await db.runAsync(`DELETE FROM recurring_transactions WHERE id = ?`, id);
}

export async function recordRecurringOccurrence(db: SQLiteDatabase, id: string) {
  let recorded = false;
  await db.withTransactionAsync(async () => {
    const rule = await db.getFirstAsync<{
      id: string; amount_minor: number; category_id: string; note: string | null;
      frequency: RecurrenceFrequency; next_due_on: string; anchor_day: number;
    }>(`SELECT id, amount_minor, category_id, note, frequency, next_due_on, anchor_day FROM recurring_transactions WHERE id = ?`, id);
    if (!rule) throw new Error('This recurring transaction no longer exists.');
    const today = new Date();
    const todayISO = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    if (rule.next_due_on > todayISO) throw new Error('This recurring transaction is not due yet.');
    const nextDueOn = nextRecurringDate(rule.next_due_on, rule.frequency, rule.anchor_day);
    const result = await db.runAsync(
      `UPDATE recurring_transactions SET next_due_on = ? WHERE id = ? AND next_due_on = ?`,
      nextDueOn, id, rule.next_due_on,
    );
    if (result.changes !== 1) throw new Error('This recurring transaction was already updated. Refresh and try again.');
    const occurrenceDate = new Date(`${rule.next_due_on}T12:00:00`);
    if (Number.isNaN(occurrenceDate.getTime())) throw new Error('The scheduled date is invalid.');
    await db.runAsync(
      `INSERT INTO expenses (id, amount_minor, category_id, note, occurred_at, created_at, kind)
       VALUES (?, ?, ?, ?, ?, ?, 'expense')`,
      `recurring-${id}-${rule.next_due_on}`, rule.amount_minor, rule.category_id, rule.note,
      occurrenceDate.toISOString(), new Date().toISOString(),
    );
    recorded = true;
  });
  return recorded;
}

export async function getExpenses(db: SQLiteDatabase, view: 'active' | 'archived' = 'active') {
  return db.getAllAsync<ExpenseRow>(`
    SELECT e.id, e.amount_minor, e.category_id, c.name AS category_name,
      c.emoji, c.color AS category_color, e.note, e.occurred_at, e.kind,
      e.payment_method, e.receipt_uri, e.split_group_id
    FROM expenses e JOIN categories c ON c.id = e.category_id
    WHERE e.deleted_at IS NULL AND ${view === 'archived' ? 'e.archived_at IS NOT NULL' : 'e.archived_at IS NULL'}
    ORDER BY e.occurred_at DESC, e.created_at DESC
  `);
}

export async function saveExpense(
  db: SQLiteDatabase,
  input: { amountMinor: number; categoryId: string; note: string; occurredAt: Date; kind: TransactionKind; paymentMethod?: PaymentMethod; receiptUri?: string | null; splitGroupId?: string | null },
) {
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO expenses (id, amount_minor, category_id, note, occurred_at, created_at, kind, payment_method, receipt_uri, split_group_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    input.amountMinor,
    input.categoryId,
    input.note.trim() || null,
    input.occurredAt.toISOString(),
    now,
    input.kind,
    input.paymentMethod ?? 'other',
    input.receiptUri ?? null,
    input.splitGroupId ?? null,
  );
}

export async function saveSplitExpenses(
  db: SQLiteDatabase,
  input: {
    parts: Array<{ amountMinor: number; categoryId: string }>;
    totalAmountMinor: number;
    note: string;
    occurredAt: Date;
    paymentMethod: PaymentMethod;
    receiptUri: string | null;
  },
) {
  if (input.parts.length < 2 || input.parts.length > 10 || !Number.isSafeInteger(input.totalAmountMinor) || input.totalAmountMinor <= 0 ||
      input.parts.some(part => !Number.isSafeInteger(part.amountMinor) || part.amountMinor <= 0 || !part.categoryId) ||
      input.parts.reduce((sum, part) => sum + part.amountMinor, 0) !== input.totalAmountMinor ||
      input.note.length > 140 || Number.isNaN(input.occurredAt.getTime()) || !['cash', 'card', 'bank', 'other'].includes(input.paymentMethod) ||
      (input.receiptUri !== null && (input.receiptUri.length > 4096 || !input.receiptUri.startsWith('file://')))) {
    throw new Error('The split transaction details are invalid.');
  }
  const splitGroupId = `split-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  await db.withTransactionAsync(async () => {
    for (const [index, part] of input.parts.entries()) {
      await db.runAsync(
        `INSERT INTO expenses (id, amount_minor, category_id, note, occurred_at, created_at, kind, payment_method, receipt_uri, split_group_id)
         VALUES (?, ?, ?, ?, ?, ?, 'expense', ?, ?, ?)`,
        `${splitGroupId}-${index + 1}`, part.amountMinor, part.categoryId, input.note.trim() || null,
        input.occurredAt.toISOString(), new Date().toISOString(), input.paymentMethod, input.receiptUri, splitGroupId,
      );
    }
  });
  return splitGroupId;
}

export async function setExpenseReceipt(db: SQLiteDatabase, id: string, receiptUri: string | null) {
  if (receiptUri !== null && (receiptUri.length > 4096 || !receiptUri.startsWith('file://'))) {
    throw new Error('The receipt attachment path is invalid.');
  }
  const result = await db.runAsync(`UPDATE expenses SET receipt_uri = ? WHERE id = ? AND deleted_at IS NULL`, receiptUri, id);
  if (result.changes !== 1) throw new Error('This transaction no longer exists.');
}

export async function updateExpense(
  db: SQLiteDatabase,
  id: string,
  input: { amountMinor: number; categoryId: string; note: string; occurredAt: Date; kind: TransactionKind; paymentMethod: PaymentMethod; receiptUri: string | null },
) {
  await db.runAsync(
    `UPDATE expenses SET amount_minor = ?, category_id = ?, note = ?, occurred_at = ?, kind = ?, payment_method = ?, receipt_uri = ?
     WHERE id = ? AND deleted_at IS NULL`,
    input.amountMinor, input.categoryId, input.note.trim() || null,
    input.occurredAt.toISOString(), input.kind, input.paymentMethod, input.receiptUri, id,
  );
}

export async function setExpenseArchived(db: SQLiteDatabase, id: string, archived: boolean) {
  await db.runAsync(
    `UPDATE expenses SET archived_at = ? WHERE id = ? AND deleted_at IS NULL`,
    archived ? new Date().toISOString() : null, id,
  );
}

export async function setExpenseDeleted(db: SQLiteDatabase, id: string, deleted: boolean) {
  await db.runAsync(
    `UPDATE expenses SET deleted_at = ? WHERE id = ?`,
    deleted ? new Date().toISOString() : null, id,
  );
}
