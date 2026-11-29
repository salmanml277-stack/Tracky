import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { SQLiteDatabase } from 'expo-sqlite';
import { initializeDatabase } from '../src/database';

function createDatabaseAdapter(database: DatabaseSync) {
  return {
    execAsync: async (source: string) => database.exec(source),
    runAsync: async (source: string, ...params: (string | number | null)[]) => {
      database.prepare(source).run(...params);
      return { changes: 0, lastInsertRowId: 0 };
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
  it('preserves receipt, split, payment, and archive fields when adding income support', async () => {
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
    } finally {
      nativeDb.close();
    }
  });
});
