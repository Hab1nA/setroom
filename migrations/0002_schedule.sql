-- Lightweight internal schedule entries (rehearsals / other plans). Idempotent for existing DBs.
CREATE TABLE IF NOT EXISTS schedule (
  id TEXT PRIMARY KEY, date TEXT NOT NULL, time TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('排练','演出','其他')),
  location TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS schedule_date ON schedule(date,time,created_at,id);
