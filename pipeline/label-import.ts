// Load labeler output (data/labels/*.json, format in LABELING.md) into the DB.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDb, DATA_DIR } from './db.ts';

const TOPICS = new Set(['programming', 'algorithms', 'systems', 'distributed-systems', 'databases',
  'system-design', 'web', 'ai-ml', 'math', 'security', 'hardware', 'science', 'engineering-craft',
  'history-of-computing']);
const LEVELS = new Set(['beginner', 'intermediate', 'advanced']);
const LABELER = process.env.LABELER ?? 'claude-session';

type Row = [string, 0 | 1, string, string, number, string, string];

const db = openDb();
const exists = db.prepare('SELECT 1 FROM videos WHERE id = ?');
const upsert = db.prepare(`
  INSERT OR REPLACE INTO labels (video_id, is_learning, topic, level, quality, summary, reason, labeled_by)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);

const dir = resolve(DATA_DIR, 'labels');
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
let ok = 0;
const problems: string[] = [];
for (const f of files) {
  const rows = JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as Row[];
  for (const [id, learn, topic, level, quality, summary, reason] of rows) {
    if (!exists.get(id)) { problems.push(`${f}: unknown id ${id}`); continue; }
    if (learn === 1 && (!TOPICS.has(topic) || !LEVELS.has(level) || quality < 1 || quality > 5)) {
      problems.push(`${f}: bad fields for ${id} (${topic}/${level}/${quality})`); continue;
    }
    upsert.run(id, learn, learn ? topic : null, learn ? level : null, learn ? quality : null,
      summary || null, reason || null, LABELER);
    ok++;
  }
}
const left = (db.prepare(`SELECT COUNT(*) n FROM videos v LEFT JOIN labels l ON l.video_id = v.id
  WHERE l.video_id IS NULL`).get() as { n: number }).n;
console.log(`${ok} labels imported from ${files.length} files; ${left} videos still unlabeled`);
if (problems.length) console.log(`problems:\n  ${problems.join('\n  ')}`);
