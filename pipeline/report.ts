// Human review of the labeled library: what got in, what got rejected, and where.
// Writes data/review.md (and prints the headline numbers).
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDb, DATA_DIR } from './db.ts';

const db = openDb();
const q = <T>(sql: string) => db.prepare(sql).all() as T[];
const one = <T>(sql: string) => db.prepare(sql).get() as T;

const totals = one<{ total: number; labeled: number; kept: number }>(`
  SELECT COUNT(*) total, COUNT(l.video_id) labeled, COALESCE(SUM(l.is_learning), 0) kept
  FROM videos v LEFT JOIN labels l ON l.video_id = v.id`);

const bySource = q<{ source: string; n: number; kept: number }>(`
  SELECT CASE WHEN v.from_seed = 1 AND v.hn_points IS NOT NULL THEN 'both'
              WHEN v.from_seed = 1 THEN 'trusted channels' ELSE 'hacker news' END source,
         COUNT(*) n, SUM(l.is_learning) kept
  FROM videos v JOIN labels l ON l.video_id = v.id GROUP BY source`);

const byChannel = q<{ channel_title: string; n: number; kept: number }>(`
  SELECT v.channel_title, COUNT(*) n, SUM(l.is_learning) kept
  FROM videos v JOIN labels l ON l.video_id = v.id WHERE v.from_seed = 1
  GROUP BY v.channel_title ORDER BY 1.0 * SUM(l.is_learning) / COUNT(*), v.channel_title`);

const byTopic = q<{ topic: string; n: number; q: number }>(`
  SELECT topic, COUNT(*) n, ROUND(AVG(quality), 1) q FROM labels
  WHERE is_learning = 1 GROUP BY topic ORDER BY n DESC`);

type V = { id: string; title: string; channel_title: string; topic: string; level: string;
  quality: number; summary: string; reason: string; hn_points: number | null };
const cols = `v.id, v.title, v.channel_title, l.topic, l.level, l.quality, l.summary, l.reason, v.hn_points`;
const rejectedSeed = q<V>(`SELECT ${cols} FROM videos v JOIN labels l ON l.video_id = v.id
  WHERE v.from_seed = 1 AND l.is_learning = 0 ORDER BY v.channel_title`);
const rejectedHn = q<V>(`SELECT ${cols} FROM videos v JOIN labels l ON l.video_id = v.id
  WHERE v.from_seed = 0 AND l.is_learning = 0 ORDER BY v.hn_points DESC LIMIT 25`);
const keptHn = q<V>(`SELECT ${cols} FROM videos v JOIN labels l ON l.video_id = v.id
  WHERE v.from_seed = 0 AND l.is_learning = 1 ORDER BY RANDOM() LIMIT 20`);

const link = (v: V) => `[${v.title.replace(/[[\]|]/g, ' ')}](https://www.youtube.com/watch?v=${v.id})`;
const pct = (a: number, b: number) => `${Math.round((100 * a) / Math.max(b, 1))}%`;

const md = [
  `# Library review`,
  ``,
  `${totals.labeled} of ${totals.total} videos labeled; **${totals.kept} kept** (${pct(totals.kept, totals.labeled)}).`,
  ``,
  `## By source`, ``, `| source | labeled | kept |`, `|---|---:|---:|`,
  ...bySource.map((r) => `| ${r.source} | ${r.n} | ${r.kept} (${pct(r.kept, r.n)}) |`),
  ``, `## Trusted channels (strictest first)`, ``, `| channel | latest videos | kept |`, `|---|---:|---:|`,
  ...byChannel.map((r) => `| ${r.channel_title} | ${r.n} | ${r.kept} (${pct(r.kept, r.n)}) |`),
  ``, `## Topics`, ``, `| topic | videos | avg quality |`, `|---|---:|---:|`,
  ...byTopic.map((r) => `| ${r.topic} | ${r.n} | ${r.q} |`),
  ``, `## Rejected from trusted channels (all)`, ``,
  `These are the cases the strict bar exists for: a good channel, but this video isn't learning.`, ``,
  ...rejectedSeed.map((v) => `- **${v.channel_title}**: ${link(v)} (${v.reason ?? ''})`),
  ``, `## Rejected from Hacker News (top 25 by points)`, ``,
  ...rejectedHn.map((v) => `- ${link(v)} (${v.channel_title}, HN ${v.hn_points}): ${v.reason ?? ''}`),
  ``, `## Kept from Hacker News (random 20)`, ``,
  ...keptHn.map((v) => `- ${link(v)} (${v.channel_title}, HN ${v.hn_points}): *${v.topic}, ${v.level}, q${v.quality}*: ${v.summary}`),
  ``,
].join('\n');

writeFileSync(resolve(DATA_DIR, 'review.md'), md);
console.log(md.split('## Topics')[0]);
console.log('Full review written to data/review.md');
