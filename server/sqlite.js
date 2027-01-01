// Tiny D1-compatible adapter over Node's built-in node:sqlite (Node >= 22.5).
// Keeps upstream store.js unchanged in shape: prepare().bind().first()/all() + batch().
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function openDatabase(path) {
  const sqlite = new DatabaseSync(path);
  sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  const prepare = sql => {
    const stmt = sqlite.prepare(sql);
    function bind(...args) {
      return {
        execute() { return {success:true, results:stmt.all(...args).map(r=>({...r}))}; },
        async first() { const row = stmt.get(...args); return row ? {...row} : null; },
        async all() { return this.execute(); },
      };
    }
    return {...bind(), bind};
  };
  return {
    sqlite,
    prepare,
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try { const result = statements.map(s => s.execute()); sqlite.exec('COMMIT'); return result; }
      catch (e) { try { sqlite.exec('ROLLBACK'); } catch {} throw e; }
    },
  };
}

function runSql(db, sql) {
  db.sqlite.exec('BEGIN IMMEDIATE');
  try { db.sqlite.exec(sql); db.sqlite.exec('COMMIT'); }
  catch (error) { try { db.sqlite.exec('ROLLBACK'); } catch {} throw error; }
}

export function migrate(db, migrationFile) {
  const exists = db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='app_meta'").get();
  if (!exists) runSql(db, readFileSync(migrationFile, 'utf8'));
  // Incremental migrations for existing databases (each file must be idempotent).
  const dir = dirname(migrationFile);
  for (const name of ['0002_schedule.sql']) {
    const file = join(dir, name);
    if (!existsSync(file)) throw new Error(`missing migration file: ${name}`);
    runSql(db, readFileSync(file, 'utf8'));
  }
  return !exists;
}
