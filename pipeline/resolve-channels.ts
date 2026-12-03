// Turn the @handles in seeds/channels.json into stable UC... channel ids (once; cached in the DB).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openDb, ROOT, UA, pool } from './db.ts';

type Seed = { handle: string; why: string };
const seeds: Seed[] = JSON.parse(readFileSync(resolve(ROOT, 'pipeline/seeds/channels.json'), 'utf8'));
const db = openDb();
const known = db.prepare('SELECT id FROM channels WHERE handle = ?');
const insert = db.prepare('INSERT OR REPLACE INTO channels (id, handle, title, why) VALUES (?, ?, ?, ?)');

const failed: string[] = [];
await pool(seeds, 4, async ({ handle, why }) => {
  if (known.get(handle)) return;
  try {
    const html = await (await fetch(`https://www.youtube.com/@${handle}`, { headers: UA })).text();
    const id = html.match(/"externalId":"(UC[\w-]{22})"/)?.[1];
    const title = html.match(/<meta property="og:title" content="([^"]*)"/)?.[1] ?? handle;
    if (!id) throw new Error('no channel id on page');
    insert.run(id, handle, title, why);
    console.log(`ok   @${handle} -> ${id} (${title})`);
  } catch (e) {
    failed.push(handle);
    console.log(`FAIL @${handle}: ${(e as Error).message}`);
  }
});

const total = (db.prepare('SELECT COUNT(*) AS n FROM channels').get() as { n: number }).n;
console.log(`\n${total} channels resolved${failed.length ? `, failed: ${failed.join(', ')}` : ''}`);
