// Single SQLite file shared by the pipeline and (later) the web app.
// Uses Node 24's built-in node:sqlite, so there are no native deps to install.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = resolve(ROOT, 'data');
mkdirSync(DATA_DIR, { recursive: true });

export function openDb(): DatabaseSync {
  // LEARNTUBE_DB lets you point at a copy (e.g. for testing) without touching the real library.
  const db = new DatabaseSync(process.env.LEARNTUBE_DB ?? resolve(DATA_DIR, 'library.db'));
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

    -- Personal state (M2). Single user, local machine: no accounts.
    CREATE TABLE IF NOT EXISTS goals (
      id        INTEGER PRIMARY KEY,
      topic     TEXT NOT NULL,
      level     TEXT,                       -- NULL = any level
      keywords  TEXT,                       -- optional, matched with full-text search
      added_at  TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS feedback (
      video_id  TEXT PRIMARY KEY,
      kind      TEXT NOT NULL CHECK (kind IN ('helped', 'hidden')),
      at        TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS progress (
      video_id  TEXT PRIMARY KEY,
      position  REAL NOT NULL,              -- seconds
      duration  REAL,
      finished  INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS saved (
      video_id  TEXT PRIMARY KEY,
      at        TEXT DEFAULT (datetime('now'))
    );

    -- M3: learning log and small key/value state (last refresh time etc.)
    CREATE TABLE IF NOT EXISTS notes (
      id         INTEGER PRIMARY KEY,
      video_id   TEXT NOT NULL,
      text       TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  `);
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
