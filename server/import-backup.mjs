// Import a setroom-web JSON backup (v4) into the local SQLite database.
// Usage: node server/import-backup.mjs <backup.json> [--replace]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, migrate } from './sqlite.js';
import { Store, backupOf, validateBackup, BAND } from './store.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2];
if (!file) { console.error('Usage: node server/import-backup.mjs <backup.json> [--replace]'); process.exit(2); }
const replace = process.argv.includes('--replace');
const dbPath = process.env.DB_PATH || path.join(HERE, '..', 'data', 'setroom.sqlite');
fs.mkdirSync(path.dirname(dbPath), {recursive: true});
const db = openDatabase(dbPath);
migrate(db, path.join(HERE, '..', 'migrations', '0001_init.sql'));
const store = new Store(db);
const raw = await store.read();
const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
validateBackup(backup, BAND); // fail early with a clear message before touching data
const hasData = raw.songs.length || raw.performances.length || raw.items.length || raw.wishlist.length || (raw.schedule || []).length;
if (hasData && !replace) {
  console.error('Database already has data. Re-run with --replace to overwrite (a pre-restore backup is kept in restore_backup).');
  process.exit(1);
}
await store.restore(backup, raw.meta.generation);
const after = await store.read();
console.log(JSON.stringify({
  db: dbPath,
  band: BAND.name,
  songs: after.songs.length,
  performances: after.performances.length,
  items: after.items.length,
  wishlist: after.wishlist.length,
  schedule: after.schedule.length,
  generation: after.meta.generation,
}, null, 2));
