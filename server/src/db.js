import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'core.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    -- Ein verschlüsseltes Dokument je Person.
    CREATE TABLE IF NOT EXISTS vaults(
      user TEXT PRIMARY KEY, rev INTEGER NOT NULL, kid TEXT NOT NULL, box BLOB NOT NULL, updated INTEGER NOT NULL);
  `);
  return {
    get: (sql, ...p) => db.prepare(sql).get(...p),
    run: (sql, ...p) => db.prepare(sql).run(...p),
    close: () => db.close(),
  };
}
