import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { SQLiteDatabase } from 'expo-sqlite';
import { addSavingsContribution, deleteSavingsGoal, getSavingsContributions, getSavingsGoals, initializeDatabase, saveSavingsGoal } from '../src/database';

function createDatabaseAdapter(database: DatabaseSync) {
  return {
    execAsync: async (source: string) => database.exec(source),
    runAsync: async (source: string, ...params: (string | number | null)[]) => {
      const result = database.prepare(source).run(...params);
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    },
    getAllAsync: async <T>(source: string, ...params: (string | number | null)[]) =>
      database.prepare(source).all(...params) as T[],
    getFirstAsync: async <T>(source: string, ...params: (string | number | null)[]) =>
      (database.prepare(source).get(...params) as T | undefined) ?? null,
    withTransactionAsync: async (task: () => Promise<void>) => {
      database.exec('BEGIN');
      try {
        await task();
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

describe('SQLite schema migration', () => {
  it('preserves transaction and favorite data while adding income support', async () => {
    const nativeDb = new DatabaseSync(':memory:');
    nativeDb.exec(`
      CREATE TABLE categories (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        emoji TEXT NOT NULL,
        color TEXT NOT NULL,
        sort_order INTEGER NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 1
      );
      INSERT INTO categories (id, name, emoji, color, sort_order) VALUES ('food', 'Food', 'F', '#fff', 1);
      CREATE TABLE expenses (
        id TEXT PRIMARY KEY NOT NULL,
        amount_minor INTEGER NOT NULL,
        category_id TEXT NOT NULL,
        note TEXT,
        occurred_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('expense', 'credit')),
        payment_method TEXT NOT NULL DEFAULT 'other',
        receipt_uri TEXT,
        split_group_id TEXT,
        archived_at TEXT,
        deleted_at TEXT
      );
      INSERT INTO expenses VALUES (
        'legacy-entry', 1250, 'food', 'receipt attached', '2026-11-29T12:00:00',
        '2026-11-29T12:00:00', 'expense', 'card', 'file:///receipts/legacy.jpg',
        'split-42', '2026-11-30T00:00:00', NULL
      );
      CREATE TABLE quick_favorites (
        id TEXT PRIMARY KEY NOT NULL,
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        category_id TEXT NOT NULL REFERENCES categories(id),
        note TEXT,
        kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'credit')),
        created_at TEXT NOT NULL
      );
      INSERT INTO quick_favorites VALUES ('legacy-favorite', 1250, 'food', 'lunch', 'expense', '2026-11-29T12:00:00');
    `);

    try {
      await initializeDatabase(createDatabaseAdapter(nativeDb) as unknown as SQLiteDatabase);
      const migrated = nativeDb.prepare(`
        SELECT payment_method, receipt_uri, split_group_id, archived_at, deleted_at
        FROM expenses WHERE id = ?
      `).get('legacy-entry');
      assert.deepEqual({ ...migrated }, {
        payment_method: 'card',
        receipt_uri: 'file:///receipts/legacy.jpg',
        split_group_id: 'split-42',
        archived_at: '2026-11-30T00:00:00',
        deleted_at: null,
      });
      const migratedFavorite = nativeDb.prepare(`
        SELECT id, amount_minor, category_id, note, kind
        FROM quick_favorites WHERE id = ?
      `).get('legacy-favorite');
      assert.deepEqual({ ...migratedFavorite }, {
        id: 'legacy-favorite',
        amount_minor: 1250,
        category_id: 'food',
        note: 'lunch',
        kind: 'expense',
      });
      nativeDb.prepare(`
        INSERT INTO quick_favorites (id, amount_minor, category_id, note, kind, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run('income-favorite', 800, 'food', null, 'income', '2026-11-30T12:00:00');
    } finally {
      nativeDb.close();
    }
  });

  it('keeps goal balances and contribution history in sync', async () => {
    const nativeDb = new DatabaseSync(':memory:');
    const db = createDatabaseAdapter(nativeDb) as unknown as SQLiteDatabase;
    try {
      await initializeDatabase(db);
      const goalId = await saveSavingsGoal(db, {
        title: 'Emergency fund',
        targetMinor: 100000,
        savedMinor: 2500,
        deadlineOn: null,
      });

      await addSavingsContribution(db, {
        goalId,
        amountMinor: 1250,
        contributedOn: '2026-11-30',
        note: 'Monthly savings',
      });

      const [goal] = await getSavingsGoals(db);
      const contributions = await getSavingsContributions(db, goalId);
      assert.equal(goal.saved_minor, 3750);
      assert.equal(contributions.length, 2);
      assert.equal(contributions.reduce((sum, contribution) => sum + contribution.amount_minor, 0), goal.saved_minor);

      await deleteSavingsGoal(db, goalId);
      assert.deepEqual(await getSavingsGoals(db), []);
      assert.deepEqual(await getSavingsContributions(db, goalId), []);
    } finally {
      nativeDb.close();
    }
  });
});
