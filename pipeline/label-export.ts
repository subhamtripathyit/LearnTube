// Write unlabeled videos as compact batches for a labeler to read (see LABELING.md).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDb, DATA_DIR } from './db.ts';

const BATCH = Number(process.env.BATCH ?? 60);
const DESC_CHARS = 260;

const db = openDb();
const rows = db.prepare(`
  SELECT v.id, v.title, v.channel_title, v.description, v.hn_title, v.hn_points, v.hn_mentions
  FROM videos v LEFT JOIN labels l ON l.video_id = v.id
  WHERE l.video_id IS NULL ORDER BY v.channel_title, v.published_at DESC`).all() as
  { id: string; title: string; channel_title: string; description: string | null; hn_title: string | null; hn_points: number | null; hn_mentions: number | null }[];

// Descriptions are mostly links, sponsor reads and timestamps: keep only the prose.
const clean = (d: string | null) => (d ?? '')
  .replace(/https?:\/\/\S+/g, '').replace(/^\s*\d{1,2}:\d{2}.*$/gm, '')
  .replace(/\s+/g, ' ').trim().slice(0, DESC_CHARS);

const dir = resolve(DATA_DIR, 'label-queue');
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

// Unique, sortable names (batch-YYYYMMDD-HHMM-NN) so new label files never overwrite older ones.
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
const names: string[] = [];
for (let i = 0; i * BATCH < rows.length; i++) {
  const lines = rows.slice(i * BATCH, (i + 1) * BATCH).map((r) => {
    const hn = r.hn_points ? ` | HN ${r.hn_points}: ${r.hn_title}`
      : r.hn_mentions ? ` | recommended in ${r.hn_mentions} HN discussions` : '';
    const desc = clean(r.description);
    return `${r.id} | ${r.channel_title} | ${r.title}${hn}${desc ? ` | ${desc}` : ''}`;
  });
  const name = `batch-${stamp}-${String(i + 1).padStart(2, '0')}`;
  names.push(name);
  writeFileSync(resolve(dir, `${name}.txt`), lines.join('\n') + '\n');
}
console.log(`${rows.length} unlabeled videos -> ${names.length} batches in data/label-queue/`);
for (const n of names) console.log(`  data/label-queue/${n}.txt  ->  data/labels/${n}.json`);
