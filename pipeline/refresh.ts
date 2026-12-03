// The daily refresh from the command line: `npm run refresh`, then `npm run label:export`.
// (The web app also runs this by itself once a day while it's open.)
import { openDb } from './db.ts';
import { refresh } from './collect.ts';

const db = openDb();
const r = await refresh(db, console.log);
const queue = (db.prepare(`SELECT COUNT(*) n FROM videos v LEFT JOIN labels l ON l.video_id = v.id
  WHERE l.video_id IS NULL`).get() as { n: number }).n;
console.log(`\n${r.added} new videos found. ${queue} waiting for review: run \`npm run label:export\` and ask Claude to label them.`);
