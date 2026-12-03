// Collectors shared by the CLI scripts and the server's daily refresh.
// All sources are free and need no API key. New videos land unlabeled, i.e. in the
// review queue; nothing reaches the library until it passes LABELING.md.
import type { DatabaseSync } from 'node:sqlite';
import { UA, pool } from './db.ts';

const decode = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
   .replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1].trim()) : null;
};
const exists = (db: DatabaseSync, id: string) => !!db.prepare('SELECT 1 FROM videos WHERE id = ?').get(id);

/** Video id from any common YouTube URL (or a bare id). Shorts URLs return 'short'. */
export function parseVideoId(raw: string): string | 'short' | null {
  const s = raw.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s.startsWith('http') ? s : `https://${s}`);
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    if (host === 'youtu.be') return /^[\w-]{11}/.exec(u.pathname.slice(1))?.[0] ?? null;
    if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null;
    if (u.pathname.startsWith('/shorts/')) return 'short';
    if (u.pathname === '/watch') return /^[\w-]{11}$/.test(u.searchParams.get('v') ?? '') ? u.searchParams.get('v') : null;
    return u.pathname.match(/^\/(?:embed|live|v)\/([\w-]{11})/)?.[1] ?? null;
  } catch { return null; }
}

/** Title/channel via YouTube's public oEmbed. Null if removed, private or not embeddable. */
export async function oembed(id: string): Promise<{ title: string; author_name: string; vertical: boolean } | null> {
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=${id}`, { headers: UA });
  if (!res.ok) return null;
  const o = await res.json() as { title: string; author_name: string; width: number; height: number };
  return { title: o.title, author_name: o.author_name, vertical: o.height > o.width };   // vertical = a Short
}

/** @handle, channel URL or UC… id -> channel id and title. */
export async function resolveChannel(input: string): Promise<{ id: string; title: string; handle: string | null } | null> {
  const s = input.trim();
  if (/^UC[\w-]{22}$/.test(s)) return { id: s, title: s, handle: null };
  let url: string;
  let handle: string | null = null;
  const m = s.match(/(?:youtube\.com\/)?(@[\w.-]+)/) ;
  if (m) { handle = m[1].slice(1); url = `https://www.youtube.com/${m[1]}`; }
  else if (/youtube\.com\/(channel|c|user)\//.test(s)) url = s.startsWith('http') ? s : `https://${s}`;
  else return null;
  const html = await (await fetch(url, { headers: UA })).text();
  const id = html.match(/"externalId":"(UC[\w-]{22})"/)?.[1] ?? html.match(/\/channel\/(UC[\w-]{22})/)?.[1];
  if (!id) return null;
  const title = decode(html.match(/<meta property="og:title" content="([^"]*)"/)?.[1] ?? handle ?? id);
  return { id, title, handle };
}

/** Latest long-form uploads (the UULF playlist excludes Shorts and lives) for the given channels. */
export async function collectRss(db: DatabaseSync, channelIds?: string[], log = (_: string) => {}) {
  const channels = (db.prepare('SELECT id, title FROM channels').all() as { id: string; title: string }[])
    .filter((c) => !channelIds || channelIds.includes(c.id));
  const upsert = db.prepare(`
    INSERT INTO videos (id, title, channel_id, channel_title, description, published_at, views, from_seed)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title, channel_id = excluded.channel_id, channel_title = excluded.channel_title,
      description = excluded.description, published_at = excluded.published_at,
      views = excluded.views, from_seed = 1`);
  let fetched = 0, added = 0;
  await pool(channels, 4, async (ch) => {
    const res = await fetch(`https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${ch.id.slice(2)}`, { headers: UA });
    if (!res.ok) return log(`FAIL ${ch.title}: HTTP ${res.status}`);
    const entries = (await res.text()).split('<entry>').slice(1);
    let n = 0;
    for (const e of entries) {
      const id = tag(e, 'yt:videoId');
      if (!id) continue;
      if (!exists(db, id)) { added++; n++; }
      const views = e.match(/<media:statistics views="(\d+)"/)?.[1];
      upsert.run(id, tag(e, 'media:title') ?? '', ch.id, ch.title, tag(e, 'media:description') ?? '',
        tag(e, 'published'), views ? Number(views) : null);
      fetched++;
    }
    log(`${String(entries.length).padStart(3)} feed, ${String(n).padStart(2)} new  ${ch.title}`);
  });
  return { channels: channels.length, fetched, added };
}

/** YouTube videos Hacker News upvoted (free Algolia API). Only new videos cost an oEmbed call. */
export async function collectHn(db: DatabaseSync, minPoints = 300, log = (_: string) => {}) {
  type Hit = { objectID: string; title: string; url: string | null; points: number; num_comments: number };
  const search = async (query: string) => {
    const hits: Hit[] = [];
    for (let page = 0; ; page++) {
      const url = `https://hn.algolia.com/api/v1/search?query=${query}&restrictSearchableAttributes=url` +
        `&tags=story&numericFilters=points%3E%3D${minPoints}&hitsPerPage=500&page=${page}`;
      const body = await (await fetch(url, { headers: UA })).json() as { hits: Hit[]; nbPages: number };
      hits.push(...body.hits);
      if (page + 1 >= body.nbPages) break;
    }
    return hits;
  };
  const hits = [...await search('youtube.com'), ...await search('youtu.be')];
  const best = new Map<string, Hit>();
  for (const h of hits) {
    const id = h.url ? parseVideoId(h.url) : null;
    if (id && id !== 'short' && (!best.has(id) || best.get(id)!.points < h.points)) best.set(id, h);
  }
  const updateHn = db.prepare(`UPDATE videos SET hn_points = ?, hn_comments = ?, hn_story_id = ?, hn_title = ? WHERE id = ?`);
  const insert = db.prepare(`INSERT INTO videos (id, title, channel_title, hn_points, hn_comments, hn_story_id, hn_title)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const fresh = [...best].filter(([id]) => !exists(db, id));
  for (const [id, h] of best) if (exists(db, id)) updateHn.run(h.points, h.num_comments, h.objectID, h.title, id);
  let added = 0, dropped = 0;
  await pool(fresh, 4, async ([id, h]) => {
    const o = await oembed(id);
    if (!o || o.vertical) { dropped++; return; }
    insert.run(id, o.title, o.author_name, h.points, h.num_comments, h.objectID, h.title);
    added++;
  });
  log(`${hits.length} HN stories -> ${best.size} videos (points >= ${minPoints}); ${added} new, ${dropped} unavailable`);
  return { stories: hits.length, videos: best.size, added };
}

/**
 * Videos people keep recommending in HN *comments* (the HackerTube signal), from the last
 * `days` days. Counts distinct discussions per video and stores the top `limit` new ones.
 */
export async function collectHnComments(db: DatabaseSync, days = 730, limit = 400, log = (_: string) => {}) {
  const LINK = /(?:youtube\.com\/(?:watch\?(?:[^"\s<]*?&(?:amp;)?)?v=|embed\/|live\/)|youtu\.be\/)([\w-]{11})/g;
  const threads = new Map<string, Set<string>>();
  const now = Math.floor(Date.now() / 1000), step = 14 * 86400;
  const windows: [number, number][] = [];
  for (let end = now; end > now - days * 86400; end -= step) windows.push([end - step, end]);
  let comments = 0;
  const fetchWindow = async ([from, to]: [number, number], query: string) => {
    for (let page = 0; ; page++) {
      const url = `https://hn.algolia.com/api/v1/search_by_date?query=${query}&tags=comment&hitsPerPage=1000&page=${page}` +
        `&numericFilters=created_at_i%3E%3D${from},created_at_i%3C${to}&attributesToRetrieve=comment_text,story_id` +
        `&attributesToHighlight=&attributesToSnippet=`;
      const res = await fetch(url, { headers: UA });
      if (!res.ok) { log(`HN ${res.status} for window ${from}`); return; }
      const body = await res.json() as { hits: { comment_text: string | null; story_id: number }[]; nbPages: number };
      for (const h of body.hits) {
        comments++;
        const text = (h.comment_text ?? '').replace(/&#x2F;/g, '/').replace(/&amp;/g, '&');
        if (text.includes('/shorts/')) continue;
        for (const m of text.matchAll(LINK)) {
          if (!threads.has(m[1])) threads.set(m[1], new Set());
          threads.get(m[1])!.add(String(h.story_id));
        }
      }
      if (page + 1 >= body.nbPages) return;
    }
  };
  const jobs = windows.flatMap((w) => [[w, 'youtube.com'], [w, 'youtu.be']] as [[number, number], string][]);
  await pool(jobs, 3, ([w, q]) => fetchWindow(w, q));

  // Recommended in the most separate discussions first; ignore one-off mentions.
  const ranked = [...threads].map(([id, s]) => ({ id, n: s.size })).filter((x) => x.n >= 2)
    .sort((a, b) => b.n - a.n);
  const setMentions = db.prepare('UPDATE videos SET hn_mentions = ? WHERE id = ?');
  for (const r of ranked) if (exists(db, r.id)) setMentions.run(r.n, r.id);
  const fresh = ranked.filter((r) => !exists(db, r.id));
  const insert = db.prepare(`INSERT INTO videos (id, title, channel_title, hn_mentions) VALUES (?, ?, ?, ?)`);
  let added = 0, dropped = 0;
  // oEmbed until we have `limit` usable new videos (some are removed, private or Shorts).
  for (let i = 0; i < fresh.length && added < limit; i += 8) {
    await pool(fresh.slice(i, i + 8), 4, async (r) => {
      if (added >= limit) return;
      const o = await oembed(r.id);
      if (!o || o.vertical) { dropped++; return; }
      insert.run(r.id, o.title, o.author_name, r.n);
      added++;
    });
  }
  log(`${comments} HN comments over ${days} days -> ${threads.size} videos linked, ${ranked.length} in 2+ discussions; ` +
    `${added} new stored, ${dropped} unavailable`);
  return { comments, linked: threads.size, repeated: ranked.length, added };
}

/** A single video you asked for. It still goes through the learning check. */
export async function addVideo(db: DatabaseSync, input: string):
  Promise<{ ok: true; id: string; title: string; already: boolean } | { ok: false; error: string }> {
  const id = parseVideoId(input);
  if (id === 'short') return { ok: false, error: 'That is a Short. Only long-form videos can be added.' };
  if (!id) return { ok: false, error: "That doesn't look like a YouTube video link." };
  const prev = db.prepare('SELECT title FROM videos WHERE id = ?').get(id) as { title: string } | undefined;
  if (prev) {
    db.prepare('UPDATE videos SET added_by_you = 1 WHERE id = ?').run(id);
    return { ok: true, id, title: prev.title, already: true };
  }
  const o = await oembed(id);
  if (!o) return { ok: false, error: "Couldn't find that video. It may be private, removed, or not embeddable." };
  if (o.vertical) return { ok: false, error: 'That is a Short. Only long-form videos can be added.' };
  db.prepare(`INSERT INTO videos (id, title, channel_title, added_by_you) VALUES (?, ?, ?, 1)`).run(id, o.title, o.author_name);
  return { ok: true, id, title: o.title, already: false };
}

/** A channel you trust. Its latest long-form uploads go to the review queue right away. */
export async function addChannel(db: DatabaseSync, input: string):
  Promise<{ ok: true; title: string; queued: number; already: boolean } | { ok: false; error: string }> {
  const ch = await resolveChannel(input).catch(() => null);
  if (!ch) return { ok: false, error: "Couldn't find that channel. Paste its @handle or channel link." };
  const already = !!db.prepare('SELECT 1 FROM channels WHERE id = ?').get(ch.id);
  if (!already) db.prepare(`INSERT INTO channels (id, handle, title, why, added_by_you) VALUES (?, ?, ?, 'Added by you', 1)`)
    .run(ch.id, ch.handle, ch.title);
  const r = await collectRss(db, [ch.id]);
  return { ok: true, title: ch.title, queued: r.added, already };
}

/** The daily refresh: trusted channels + Hacker News. */
export async function refresh(db: DatabaseSync, log = (_: string) => {}) {
  // Anything already here before the first refresh is the original library, not "new".
  db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('baseline', datetime('now'))`).run();
  const rss = await collectRss(db, undefined, log);
  const hn = await collectHn(db, 300, log);
  db.prepare(`INSERT INTO meta (key, value) VALUES ('last_refresh', datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  return { added: rss.added + hn.added, rss, hn };
}
