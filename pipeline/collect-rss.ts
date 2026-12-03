// Pull each trusted channel's latest long-form uploads (see collect.ts). New ones go to the review queue.
import { openDb } from './db.ts';
import { collectRss } from './collect.ts';

const r = await collectRss(openDb(), undefined, console.log);
console.log(`\n${r.fetched} videos in feeds from ${r.channels} channels, ${r.added} new (waiting for review)`);
