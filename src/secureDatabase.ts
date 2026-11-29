import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { initializeDatabase } from './database';

export const LEGACY_DATABASE_NAME = 'tracky.db';
export const ENCRYPTED_DATABASE_NAME = 'tracky-encrypted.db';

const encryptionKeyName = 'tracky.sqlcipher.key.v1';
const migrationMarkerName = 'tracky.sqlcipher.migration-complete.v1';
const secureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

function quoteSqlString(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

function quoteSqlIdentifier(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

function legacyDatabasePath(encryptedPath: string) {
  const separator = Math.max(encryptedPath.lastIndexOf('/'), encryptedPath.lastIndexOf('\\'));
  if (separator < 0 || !encryptedPath.slice(separator + 1).endsWith(ENCRYPTED_DATABASE_NAME)) {
    throw new Error('Tracky could not locate its previous database for safe encryption.');
  }
  return `${encryptedPath.slice(0, separator + 1)}${LEGACY_DATABASE_NAME}`;
}

async function getUserTables(db: SQLiteDatabase, schema: 'main' | 'legacy') {
  return db.getAllAsync<{ name: string }>(
    `SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  );
}

async function databaseIntegrityIsValid(db: SQLiteDatabase, schema: 'main' | 'legacy') {
  const result = await db.getFirstAsync<{ integrity_check: string }>(`PRAGMA ${schema}.integrity_check`);
  return result?.integrity_check === 'ok';
}

async function removeLegacyDatabaseFiles(databasePath: string) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const path = `${databasePath}${suffix}`;
    if ((await FileSystem.getInfoAsync(path)).exists) await FileSystem.deleteAsync(path);
  }
}

async function migratePlaintextDatabase(db: SQLiteDatabase, databasePath: string) {
  let attached = false;
  try {
    await db.execAsync(`ATTACH DATABASE ${quoteSqlString(databasePath)} AS legacy KEY '';`);
    attached = true;
    if (!await databaseIntegrityIsValid(db, 'legacy')) {
      throw new Error('Tracky could not verify the old database. Your original data has been kept unchanged.');
    }

    const sourceTables = await getUserTables(db, 'legacy');
    if (sourceTables.length === 0) return;

    const exportResult = await db.getFirstAsync<{ result: number }>(
      `SELECT sqlcipher_export('main', 'legacy') AS result`,
    );
    if (exportResult?.result !== 0 || !await databaseIntegrityIsValid(db, 'main')) {
      throw new Error('Tracky could not verify the encrypted database. Your original data has been kept unchanged.');
    }

    const targetTables = await getUserTables(db, 'main');
    if (sourceTables.length !== targetTables.length ||
      sourceTables.some((table, index) => table.name !== targetTables[index]?.name)) {
      throw new Error('The encrypted database does not match the previous database. Your original data has been kept unchanged.');
    }

    for (const { name } of sourceTables) {
      const table = quoteSqlIdentifier(name);
      const source = await db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM legacy.${table}`);
      const target = await db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM main.${table}`);
      if (source?.count !== target?.count) {
        throw new Error('The encrypted database does not contain all previous records. Your original data has been kept unchanged.');
      }
    }
  } finally {
    if (attached) await db.execAsync('DETACH DATABASE legacy;');
  }
}

async function clearIncompleteEncryptedDatabase(db: SQLiteDatabase) {
  const tables = await getUserTables(db, 'main');
  await db.execAsync('PRAGMA foreign_keys = OFF;');
  for (const { name } of tables) {
    await db.execAsync(`DROP TABLE IF EXISTS ${quoteSqlIdentifier(name)};`);
  }
  await db.execAsync('PRAGMA foreign_keys = ON;');
}

async function getOrCreateEncryptionKey(db: SQLiteDatabase) {
  if (!await SecureStore.isAvailableAsync()) {
    throw new Error('Secure storage is unavailable. Tracky cannot safely open the encrypted database.');
  }

  const storedKey = await SecureStore.getItemAsync(encryptionKeyName, secureStoreOptions);
  if (storedKey !== null) {
    if (!/^[\da-f]{64}$/i.test(storedKey)) {
      throw new Error('Tracky’s encryption key is invalid. The database was not changed.');
    }
    return storedKey;
  }

  const databaseFile = await FileSystem.getInfoAsync(db.databasePath);
  const hasExistingEncryptedFile = databaseFile.exists && (databaseFile.size ?? 0) > 0;
  if (hasExistingEncryptedFile) {
    throw new Error('Tracky found an encrypted database but its secure key is missing. It did not create a replacement. Restore a Tracky backup to recover your data.');
  }

  const key = Array.from(await Crypto.getRandomBytesAsync(32), byte => byte.toString(16).padStart(2, '0')).join('');
  await SecureStore.setItemAsync(encryptionKeyName, key, secureStoreOptions);
  return key;
}

export async function initializeAppDatabase(db: SQLiteDatabase) {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') {
    await initializeDatabase(db);
    return;
  }

  const previousDatabasePath = legacyDatabasePath(db.databasePath);
  const previousDatabase = await FileSystem.getInfoAsync(previousDatabasePath);
  const key = await getOrCreateEncryptionKey(db);
  await db.execAsync(`PRAGMA key = "x'${key}'";`);
  const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
  if (!cipher?.cipher_version) {
    throw new Error('SQLCipher is not available in this app build. Install a custom native development or release build before using Tracky.');
  }

  const version = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const migrationComplete = await SecureStore.getItemAsync(migrationMarkerName, secureStoreOptions);
  if (previousDatabase.exists && version?.user_version === 0 && migrationComplete !== 'true') {
    await clearIncompleteEncryptedDatabase(db);
    await migratePlaintextDatabase(db, previousDatabasePath);
  } else if (previousDatabase.exists && migrationComplete !== 'true' && version?.user_version !== 1) {
    throw new Error('Tracky found both old and encrypted databases but cannot confirm a completed migration. Both files were preserved.');
  }

  await initializeDatabase(db);
  await db.execAsync('PRAGMA user_version = 1;');
  await SecureStore.setItemAsync(migrationMarkerName, 'true', secureStoreOptions);
  if (previousDatabase.exists) await removeLegacyDatabaseFiles(previousDatabasePath);
}
