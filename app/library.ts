// Queries over the labeled library plus the personal layer (goals, feedback, progress, saved).
// Only is_learning = 1 videos are ever visible; personalization only reorders them.
import type { DatabaseSync } from 'node:sqlite';

export type Video = {
  id: string; title: string; channel_title: string; summary: string; topic: string;
  level: string; quality: number; hn_points: number | null; hn_story_id: string | null;
  published_at: string | null;
  position: number | null; duration: number | null; finished: number | null;
  feedback: 'helped' | 'hidden' | null; saved: number;
};
export type Pick = Video & { note: string };
export type Goal = { id: number; topic: string; level: string | null; keywords: string | null };
export type Series = { name: string; parts: Video[]; index: number };
export type Note = { id: number; video_id: string; text: string; created_at: string; title: string;
  channel_title: string; topic: string | null };

export const TOPICS: Record<string, string> = {
  'ai-ml': 'AI & machine learning', programming: 'Programming', math: 'Math',
  systems: 'Systems & low-level', science: 'Science', databases: 'Databases',
  hardware: 'Hardware & electronics', algorithms: 'Algorithms', web: 'Web & networking',
  'distributed-systems': 'Distributed systems', security: 'Security',
  'system-design': 'System design', 'history-of-computing': 'History of computing',
  'engineering-craft': 'Engineering craft',
};
export const LEVELS = ['beginner', 'intermediate', 'advanced'];
export const fmtTime = (s: number) => {
  const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(sec).padStart(2, '0')}`;
};

const COLS = `v.id, v.title, v.channel_title, l.summary, l.topic, l.level, l.quality,
  v.hn_points, v.hn_story_id, v.published_at, p.position, p.duration, p.finished,
  f.kind AS feedback, (sv.video_id IS NOT NULL) AS saved`;
const JOINS = `JOIN labels l ON l.video_id = v.id AND l.is_learning = 1
  LEFT JOIN progress p ON p.video_id = v.id
  LEFT JOIN feedback f ON f.video_id = v.id
  LEFT JOIN saved sv ON sv.video_id = v.id`;
const FROM = `FROM videos v ${JOINS}`;
const VISIBLE = `(f.kind IS NULL OR f.kind != 'hidden')`;
// Ranking is about what is worth learning from, never about what keeps you watching.
const RANK = `l.quality DESC, COALESCE(v.hn_points, 0) DESC, v.published_at DESC`;

// ---- Series detection -------------------------------------------------------------
// Titles like "Building makemore Part 3: …", "Distributed Systems 7.2: …",
// "… | Information theory, part 2", "AI Interview #8 - …". A series needs 2+ videos
// from one channel sharing the same prefix.
const GENERIC = new Set(['lecture', 'part', 'chapter', 'episode', 'lesson', 'video', 'day', 'week', 'session']);
function seriesKey(title: string): { prefix: string; order: number } | null {
  for (const seg of title.split(/\s+[|•–-]\s+|:\s+/)) {
    const m = seg.trim().match(/^(.*?[A-Za-z].*?)[\s,]+(?:part|chapter|episode|lecture|lesson)?\s*#?(\d{1,2})(?:\.(\d{1,2}))?\s*$/i);
    if (!m) continue;
    const prefix = m[1].trim().replace(/[\s,]+$/, '');
    if (prefix.length < 4 || GENERIC.has(prefix.toLowerCase())) continue;
    return { prefix, order: Number(m[2]) * 100 + Number(m[3] ?? 0) };
  }
  return null;
}

export function createLibrary(db: DatabaseSync) {
  const all = <T>(sql: string, ...p: (string | number | null)[]) => db.prepare(sql).all(...p) as T[];
  const byIds = (ids: string[]) => ids.length
    ? all<Video>(`SELECT ${COLS} ${FROM} WHERE v.id IN (${ids.map(() => '?').join(',')})`, ...ids) : [];
  const seriesOf = new Map<string, { key: string; name: string; order: number }>();
  const seriesMembers = new Map<string, { id: string; order: number }[]>();

  // The search index and series map are derived from the labels. They're rebuilt whenever
  // the labels change (e.g. after `npm run label:import`), checked cheaply on each request.
  let version = '';
  function sync(): boolean {
    const v = JSON.stringify(db.prepare('SELECT COUNT(*) n, MAX(labeled_at) m, SUM(is_learning) k FROM labels').get());
    if (v === version) return false;
    version = v;
    db.exec(`
      DROP TABLE IF EXISTS search;
      CREATE VIRTUAL TABLE search USING fts5(
        id UNINDEXED, title, summary, channel, topic, hn_title, tokenize = 'porter unicode61');
      INSERT INTO search SELECT v.id, v.title, l.summary, v.channel_title, l.topic, COALESCE(v.hn_title, '')
        FROM videos v JOIN labels l ON l.video_id = v.id AND l.is_learning = 1;`);
    seriesOf.clear();
    seriesMembers.clear();
    const groups = new Map<string, { id: string; order: number; name: string }[]>();
    for (const r of all<{ id: string; title: string; channel_title: string }>(
      `SELECT v.id, v.title, v.channel_title FROM videos v JOIN labels l ON l.video_id = v.id AND l.is_learning = 1`)) {
      const k = seriesKey(r.title);
      if (!k) continue;
      const key = `${r.channel_title}|${k.prefix.toLowerCase()}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push({ id: r.id, order: k.order, name: k.prefix });
    }
    for (const [key, members] of groups) {
      if (members.length < 2) continue;
      members.sort((a, b) => a.order - b.order);
      seriesMembers.set(key, members);
      for (const m of members) seriesOf.set(m.id, { key, name: members[0].name, order: m.order });
    }
    return true;
  }
  sync();
  // First run of M3: everything already here counts as the original library, not "new".
  db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('baseline', datetime('now'))`).run();

  const neighbour = (id: string, step: 1 | -1): string | null => {
    const s = seriesOf.get(id);
    if (!s) return null;
    const list = seriesMembers.get(s.key)!;
    return list[list.findIndex((m) => m.id === id) + step]?.id ?? null;
  };

  const lib = {
    sync,
    stats: () => db.prepare(`SELECT COUNT(*) n, COUNT(DISTINCT v.channel_title) channels
      FROM videos v JOIN labels l ON l.video_id = v.id AND l.is_learning = 1`).get() as { n: number; channels: number },

    topics: () => all<{ topic: string; n: number }>(
      `SELECT l.topic, COUNT(*) n ${FROM} WHERE ${VISIBLE} GROUP BY l.topic ORDER BY n DESC`),

    topPerTopic: (topic: string, n: number) =>
      all<Video>(`SELECT ${COLS} ${FROM} WHERE l.topic = ? AND ${VISIBLE} ORDER BY ${RANK} LIMIT ?`, topic, n),

    byTopic(topic: string, level: string | null, page: number, size: number) {
      const where = `WHERE l.topic = ? AND ${VISIBLE}${level ? ' AND l.level = ?' : ''}`;
      const p = level ? [topic, level] : [topic];
      const total = (db.prepare(`SELECT COUNT(*) n ${FROM} ${where}`).get(...p) as { n: number }).n;
      const videos = all<Video>(`SELECT ${COLS} ${FROM} ${where} ORDER BY ${RANK} LIMIT ? OFFSET ?`,
        ...p, size, (page - 1) * size);
      return { total, videos };
    },

    search(q: string, limit = 30): Video[] {
      // Every word must match (as a prefix); punctuation is dropped so user input can't break FTS syntax.
      const terms = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      if (!terms.length) return [];
      return all<Video>(`SELECT ${COLS} FROM search JOIN videos v ON v.id = search.id ${JOINS}
        WHERE search MATCH ? AND ${VISIBLE}
        ORDER BY bm25(search, 0, 10, 4, 3, 2, 2) - l.quality * 0.5 LIMIT ?`,
        terms.map((t) => `"${t}"*`).join(' '), limit);
    },

    get: (id: string) => db.prepare(`SELECT ${COLS} ${FROM} WHERE v.id = ?`).get(id) as Video | undefined,

    // "Up next" stays on the same topic, preferring the same level and things you haven't finished.
    related: (v: Video, n: number) => all<Video>(`SELECT ${COLS} ${FROM}
      WHERE l.topic = ? AND v.id != ? AND ${VISIBLE}
      ORDER BY COALESCE(p.finished, 0), (l.level = ?) DESC, ${RANK} LIMIT ?`,
      v.topic, v.id, v.level, n),

    fromChannel: (channel: string, exceptId: string | null, n: number) => all<Video>(
      `SELECT ${COLS} ${FROM} WHERE v.channel_title = ? AND v.id != ? AND ${VISIBLE} ORDER BY ${RANK} LIMIT ?`,
      channel, exceptId ?? '', n),

    // ---- Series ----
    series(id: string): Series | null {
      const s = seriesOf.get(id);
      if (!s) return null;
      const ids = seriesMembers.get(s.key)!.map((m) => m.id);
      const rows = new Map(byIds(ids).map((v) => [v.id, v]));
      const parts = ids.map((i) => rows.get(i)!).filter(Boolean);
      return { name: s.name, parts, index: parts.findIndex((v) => v.id === id) };
    },
    nextInSeries: (id: string) => { const n = neighbour(id, 1); return n ? lib.get(n) ?? null : null; },

    // ---- Personal: continue learning & for you ----
    continueLearning(n: number): Pick[] {
      const out: Pick[] = all<Video>(`SELECT ${COLS} ${FROM}
        WHERE p.finished = 0 AND p.position >= 30 AND ${VISIBLE} ORDER BY p.updated_at DESC LIMIT ?`, n)
        .map((v) => ({ ...v, note: `Resume at ${fmtTime(v.position!)}` }));
      // Next part of any series where you finished the previous part and haven't started this one.
      for (const { video_id } of all<{ video_id: string }>(
        `SELECT video_id FROM progress WHERE finished = 1 ORDER BY updated_at DESC LIMIT 50`)) {
        if (out.length >= n) break;
        const next = lib.nextInSeries(video_id);
        if (!next || next.position != null || next.feedback === 'hidden' || out.some((o) => o.id === next.id)) continue;
        out.push({ ...next, note: `Next in ${seriesOf.get(next.id)!.name}` });
      }
      return out;
    },

    forYou(n: number, exclude: Set<string> = new Set()): Pick[] {
      const goals = lib.goals();
      // A note in the learning log counts like "This helped" (you learned something from it).
      const fb = all<{ topic: string; channel_title: string; kind: string }>(`SELECT l.topic, v.channel_title, f.kind
        FROM feedback f JOIN videos v ON v.id = f.video_id JOIN labels l ON l.video_id = v.id
        UNION ALL
        SELECT l.topic, v.channel_title, 'helped' FROM (SELECT DISTINCT video_id FROM notes) n
        JOIN videos v ON v.id = n.video_id JOIN labels l ON l.video_id = v.id
        WHERE NOT EXISTS (SELECT 1 FROM feedback f WHERE f.video_id = n.video_id)`);
      if (!goals.length && !fb.some((f) => f.kind === 'helped')) return [];

      const count = (kind: string, field: 'topic' | 'channel_title') => {
        const m = new Map<string, number>();
        for (const f of fb) if (f.kind === kind) m.set(f[field], (m.get(f[field]) ?? 0) + 1);
        return m;
      };
      const likedTopic = count('helped', 'topic'), likedChannel = count('helped', 'channel_title');
      const hiddenTopic = count('hidden', 'topic'), hiddenChannel = count('hidden', 'channel_title');
      const keywordHits = new Map<string, string>();
      for (const g of goals) if (g.keywords) for (const v of lib.search(g.keywords, 120))
        if (v.topic === g.topic && !keywordHits.has(v.id)) keywordHits.set(v.id, g.keywords);

      // Candidates: visible, not finished, not already in progress (those live in "continue").
      const candidates = all<Video>(`SELECT ${COLS} ${FROM}
        WHERE ${VISIBLE} AND COALESCE(p.finished, 0) = 0 AND COALESCE(p.position, 0) < 30`);
      const scored = candidates.map((v) => {
        let personal = 0;
        let note = '';
        for (const g of goals.filter((g) => g.topic === v.topic)) {
          const s = 3 + (g.level ? (g.level === v.level ? 1.5 : -1.5) : 0);
          if (s > personal) { personal = s; note = `Your goal: ${TOPICS[g.topic]}${g.level ? `, ${g.level}` : ''}`; }
        }
        if (keywordHits.has(v.id)) { personal += 2; note = `Matches “${keywordHits.get(v.id)}”`; }
        const lt = Math.min(likedTopic.get(v.topic) ?? 0, 3), lc = Math.min(likedChannel.get(v.channel_title) ?? 0, 2);
        personal += lt * 0.8 + lc * 0.6;
        if (!note && lc) note = `You found ${v.channel_title} helpful`;
        else if (!note && lt) note = `You liked ${TOPICS[v.topic]} videos`;
        const prev = neighbour(v.id, -1);
        if (prev && lib.get(prev)?.finished) { personal += 4; note = `Next in ${seriesOf.get(v.id)!.name}`; }
        const penalty = Math.min(hiddenChannel.get(v.channel_title) ?? 0, 3) * 0.7
          + Math.min(hiddenTopic.get(v.topic) ?? 0, 3) * 0.3;
        const score = personal - penalty + v.quality * 0.6 + Math.log10(1 + (v.hn_points ?? 0)) * 0.3;
        return { v, personal, score, note };
      }).filter((x) => x.personal > 0).sort((a, b) => b.score - a.score);

      // At most 2 per channel so one prolific channel can't take over.
      const perChannel = new Map<string, number>();
      const out: Pick[] = [];
      for (const x of scored) {
        if (exclude.has(x.v.id)) continue;
        const c = perChannel.get(x.v.channel_title) ?? 0;
        if (c >= 2) continue;
        perChannel.set(x.v.channel_title, c + 1);
        out.push({ ...x.v, note: x.note });
        if (out.length >= n) break;
      }
      return out;
    },

    history: (n: number) => all<Video>(`SELECT ${COLS} ${FROM} WHERE p.video_id IS NOT NULL
      ORDER BY p.updated_at DESC LIMIT ?`, n),
    savedList: () => all<Video>(`SELECT ${COLS} ${FROM} WHERE sv.video_id IS NOT NULL ORDER BY sv.at DESC`),
    hiddenList: () => all<Video>(`SELECT ${COLS} ${FROM} WHERE f.kind = 'hidden' ORDER BY f.at DESC`),

    // ---- Personal: writes ----
    setProgress(id: string, position: number, duration: number | null, ended: boolean) {
      const done = ended || (duration != null && duration > 0 && position / duration >= 0.95) ? 1 : 0;
      db.prepare(`INSERT INTO progress (video_id, position, duration, finished, updated_at)
        VALUES (?, ?, ?, ?, datetime('now'))
        ON CONFLICT(video_id) DO UPDATE SET position = excluded.position,
          duration = COALESCE(excluded.duration, duration),
          finished = MAX(finished, excluded.finished), updated_at = excluded.updated_at`)
        .run(id, position, duration, done);
    },
    setFeedback(id: string, kind: 'helped' | 'hidden' | null) {
      if (kind) db.prepare(`INSERT INTO feedback (video_id, kind) VALUES (?, ?)
        ON CONFLICT(video_id) DO UPDATE SET kind = excluded.kind, at = datetime('now')`).run(id, kind);
      else db.prepare('DELETE FROM feedback WHERE video_id = ?').run(id);
    },
    setSaved(id: string, saved: boolean) {
      if (saved) db.prepare('INSERT OR IGNORE INTO saved (video_id) VALUES (?)').run(id);
      else db.prepare('DELETE FROM saved WHERE video_id = ?').run(id);
    },
    clearHistory: () => db.exec('DELETE FROM progress'),

    goals: () => all<Goal>('SELECT id, topic, level, keywords FROM goals ORDER BY id'),
    addGoal: (topic: string, level: string | null, keywords: string | null) =>
      db.prepare('INSERT INTO goals (topic, level, keywords) VALUES (?, ?, ?)').run(topic, level, keywords),
    removeGoal: (id: number) => db.prepare('DELETE FROM goals WHERE id = ?').run(id),

    // ---- Learning log ----
    notesFor: (id: string) => all<Note>(`SELECT n.id, n.video_id, n.text, n.created_at, v.title, v.channel_title, l.topic
      FROM notes n JOIN videos v ON v.id = n.video_id LEFT JOIN labels l ON l.video_id = v.id
      WHERE n.video_id = ? ORDER BY n.id`, id),
    log: (limit = 300) => all<Note>(`SELECT n.id, n.video_id, n.text, n.created_at, v.title, v.channel_title, l.topic
      FROM notes n JOIN videos v ON v.id = n.video_id LEFT JOIN labels l ON l.video_id = v.id
      ORDER BY n.id DESC LIMIT ?`, limit),
    addNote(id: string, text: string): Note {
      const r = db.prepare('INSERT INTO notes (video_id, text) VALUES (?, ?)').run(id, text);
      return lib.notesFor(id).find((n) => n.id === Number(r.lastInsertRowid))!;
    },
    deleteNote: (noteId: number) => db.prepare('DELETE FROM notes WHERE id = ?').run(noteId),

    // ---- Library updates (M3) ----
    meta: (key: string) => (db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null,
    queue: (limit = 100) => all<{ id: string; title: string; channel_title: string; hn_points: number | null;
      from_seed: number; added_by_you: number; discovered_at: string }>(`SELECT v.id, v.title, v.channel_title, v.hn_points,
      v.from_seed, v.added_by_you, v.discovered_at FROM videos v LEFT JOIN labels l ON l.video_id = v.id
      WHERE l.video_id IS NULL ORDER BY v.discovered_at DESC LIMIT ?`, limit),
    queueCount: () => (db.prepare(`SELECT COUNT(*) n FROM videos v LEFT JOIN labels l ON l.video_id = v.id
      WHERE l.video_id IS NULL`).get() as { n: number }).n,
    // Things you added yourself, with what the learning check decided.
    yourAdditions: () => all<{ id: string; title: string; channel_title: string; is_learning: number | null; reason: string | null }>(
      `SELECT v.id, v.title, v.channel_title, l.is_learning, l.reason FROM videos v LEFT JOIN labels l ON l.video_id = v.id
       WHERE v.added_by_you = 1 ORDER BY v.discovered_at DESC LIMIT 50`),
    yourChannels: () => all<{ id: string; title: string; added_at: string }>(
      `SELECT id, title, added_at FROM channels WHERE added_by_you = 1 ORDER BY added_at DESC`),
    // Accepted videos found after the original library was built, from the last 7 days.
    newThisWeek: (n: number) => all<Video>(`SELECT ${COLS} ${FROM}
      WHERE ${VISIBLE} AND v.discovered_at > COALESCE((SELECT value FROM meta WHERE key = 'baseline'), '')
        AND v.discovered_at > datetime('now', '-7 days')
      ORDER BY v.discovered_at DESC, ${RANK} LIMIT ?`, n),
  };
  return lib;
}
export type Library = ReturnType<typeof createLibrary>;
