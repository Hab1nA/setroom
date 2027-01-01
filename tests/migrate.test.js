import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {openDatabase, migrate} from '../server/sqlite.js';

const MIGRATION = new URL('../migrations/0001_init.sql', import.meta.url);
const hasSchedule = db => !!db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schedule'").get();

test('migrate upgrades an existing database in place and is idempotent', () => {
  const db = openDatabase(':memory:');
  db.sqlite.exec(readFileSync(MIGRATION, 'utf8'));
  db.sqlite.exec("INSERT INTO songs (id,name,version,languages,status,revision,created_at,updated_at) VALUES ('s1','曲目','原版','[\"仅日语\"]','可演',1,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')");
  db.sqlite.exec('DROP TABLE schedule');
  assert.equal(hasSchedule(db), false);
  assert.equal(migrate(db, MIGRATION.pathname.replace(/^\/([A-Za-z]:)/, '$1')), false);
  assert.equal(hasSchedule(db), true);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM songs').get().n, 1);
  assert.equal(migrate(db, MIGRATION.pathname.replace(/^\/([A-Za-z]:)/, '$1')), false);
  assert.equal(hasSchedule(db), true);
});

test('fresh database runs the initial migration and schedule migration', () => {
  const db = openDatabase(':memory:');
  const fresh = migrate(db, MIGRATION.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  assert.equal(fresh, true);
  assert.equal(hasSchedule(db), true);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM app_meta').get().n, 1);
});
