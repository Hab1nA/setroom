-- Setroom single-band schema for 霓虹折叠 FoldingSpalinen.
-- One database = one band; no multi-band/tenant columns.
CREATE TABLE app_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0
);
INSERT INTO app_meta VALUES (1, lower(hex(randomblob(16))), 0);

-- Reject the entire write if its read snapshot is stale (batch is atomic).
CREATE TRIGGER reject_stale_write BEFORE UPDATE OF revision ON app_meta
WHEN NEW.revision != OLD.revision + 1
BEGIN
  SELECT RAISE(ABORT, 'SETROOM_CONFLICT');
END;

CREATE TABLE songs (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL,
  languages TEXT NOT NULL CHECK (json_valid(languages)),
  status TEXT NOT NULL CHECK (status IN ('可演','大饼','取消')),
  revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX songs_created ON songs(created_at DESC,id);

CREATE TABLE performances (
  id TEXT PRIMARY KEY, date TEXT NOT NULL, name TEXT NOT NULL,
  organizer TEXT NOT NULL, venue TEXT NOT NULL, languages TEXT NOT NULL CHECK (json_valid(languages)),
  status TEXT NOT NULL CHECK (status IN ('计划中','已完成','已取消')),
  completed_at TEXT, revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX performances_date ON performances(date,created_at,id);

CREATE TABLE setlist_items (
  id TEXT PRIMARY KEY,
  performance_id TEXT NOT NULL REFERENCES performances(id) ON DELETE CASCADE,
  song_id TEXT NOT NULL REFERENCES songs(id), position INTEGER NOT NULL,
  note TEXT NOT NULL, snapshot TEXT CHECK (snapshot IS NULL OR json_valid(snapshot)),
  UNIQUE (performance_id, position)
);
CREATE INDEX setlist_song ON setlist_items(song_id);

CREATE TABLE wishlist (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL, version TEXT NOT NULL,
  languages TEXT NOT NULL CHECK (json_valid(languages)),
  initiator TEXT NOT NULL,
  supporters TEXT NOT NULL CHECK (json_valid(supporters)),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX wishlist_created ON wishlist(created_at DESC,id);

CREATE TABLE restore_backup (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  created_at TEXT NOT NULL, payload TEXT NOT NULL
);


CREATE TABLE schedule (
  id TEXT PRIMARY KEY, date TEXT NOT NULL, time TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('排练','演出','其他')),
  location TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX schedule_date ON schedule(date,time,created_at,id);

CREATE TABLE request_limits (bucket TEXT PRIMARY KEY, hits INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX request_limits_expiry ON request_limits(expires);
