// Two SQLite files, opened as one connection:
//   data/library.db   the shared video library (videos, labels, channels). Safe to commit.
//   data/personal.db  YOUR data (goals, feedback, progress, saved, notes). Never committed.
// personal.db is ATTACHed as "me"; SQL can use its tables unqualified (e.g. `progress`).
// Uses Node 24's built-in node:sqlite, so there are no native deps to install.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = resolve(ROOT, 'data');
mkdirSync(DATA_DIR, { recursive: true });

const PERSONAL_TABLES = ['goals', 'feedback', 'progress', 'saved', 'notes'];

export function openDb(): DatabaseSync {
  // LEARNTUBE_DB lets you point at a copy (e.g. for testing) without touching the real library;
  // personal.db then lives next to that copy unless LEARNTUBE_PERSONAL_DB says otherwise.
  const libraryPath = process.env.LEARNTUBE_DB ?? resolve(DATA_DIR, 'library.db');
  const personalPath = process.env.LEARNTUBE_PERSONAL_DB ?? resolve(dirname(libraryPath), 'personal.db');
  const db = new DatabaseSync(libraryPath);
  db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS channels (
      id         TEXT PRIMARY KEY,          -- UC... channel id
      handle     TEXT UNIQUE,
      title      TEXT,
      why        TEXT,
      added_at   TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS videos (
      id            TEXT PRIMARY KEY,       -- 11-char YouTube video id
      title         TEXT NOT NULL,
      channel_id    TEXT,
      channel_title TEXT,
      description   TEXT,
      published_at  TEXT,
      views         INTEGER,
      from_seed     INTEGER DEFAULT 0,      -- came from a trusted channel's long-form feed
      hn_points     INTEGER,                -- best-scoring HN story linking this video
      hn_comments   INTEGER,
      hn_story_id   TEXT,
      hn_title      TEXT,
      discovered_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS labels (
      video_id    TEXT PRIMARY KEY REFERENCES videos(id),
      is_learning INTEGER NOT NULL,         -- 1 = allowed into the library
      topic       TEXT,
      level       TEXT,                     -- beginner | intermediate | advanced
      quality     INTEGER,                  -- 1..5
      summary     TEXT,
      reason      TEXT,                     -- short note, mostly for rejections
      labeled_by  TEXT,
      labeled_at  TEXT DEFAULT (datetime('now'))
    );

    -- Library-level state (last refresh time etc.)
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  `);

  // ---- Personal data: a separate file, never committed ----
  db.prepare('ATTACH DATABASE ? AS me').run(personalPath);
  db.exec(`
    PRAGMA me.journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS me.goals (
      id        INTEGER PRIMARY KEY,
      topic     TEXT NOT NULL,
      level     TEXT,                       -- NULL = any level
      keywords  TEXT,                       -- optional, matched with full-text search
      added_at  TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS me.feedback (
      video_id  TEXT PRIMARY KEY,
      kind      TEXT NOT NULL CHECK (kind IN ('helped', 'hidden')),
      at        TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS me.progress (
      video_id  TEXT PRIMARY KEY,
      position  REAL NOT NULL,              -- seconds
      duration  REAL,
      finished  INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS me.saved (
      video_id  TEXT PRIMARY KEY,
      at        TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS me.notes (
      id         INTEGER PRIMARY KEY,
      video_id   TEXT NOT NULL,
      text       TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);
  // One-time move: older versions kept personal tables inside library.db. Copy them over,
  // drop them, then VACUUM so no trace of your data is left in the file that gets committed.
  // Safe to re-run: copying uses INSERT OR IGNORE, and the drop only happens after the copy.
  const legacy = (db.prepare(`SELECT name FROM main.sqlite_master WHERE type = 'table'`).all() as { name: string }[])
    .map((r) => r.name).filter((n) => PERSONAL_TABLES.includes(n));
  if (legacy.length) {
    for (const t of legacy) {
      db.exec(`INSERT OR IGNORE INTO me.${t} SELECT * FROM main.${t}`);
      db.exec(`DROP TABLE main.${t}`);
    }
    db.exec('VACUUM main');
  }
  // Columns added after the first release: add them to older databases.
  const cols = (db.prepare('PRAGMA table_info(videos)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('added_by_you')) db.exec('ALTER TABLE videos ADD COLUMN added_by_you INTEGER DEFAULT 0');
  // Number of distinct HN discussions whose comments recommended this video.
  if (!cols.includes('hn_mentions')) db.exec('ALTER TABLE videos ADD COLUMN hn_mentions INTEGER');
  const chCols = (db.prepare('PRAGMA table_info(channels)').all() as { name: string }[]).map((c) => c.name);
  if (!chCols.includes('added_by_you')) db.exec('ALTER TABLE channels ADD COLUMN added_by_you INTEGER DEFAULT 0');
  return db;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Run async jobs with a small concurrency cap so we stay polite to public endpoints.
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export const UA = { 'User-Agent': 'learntube-personal-prototype/0.1', 'Accept-Language': 'en' };
