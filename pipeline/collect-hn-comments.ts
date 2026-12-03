// Videos repeatedly recommended in Hacker News comments (the HackerTube signal).
// Env: HN_DAYS (default 730), LIMIT (default 400 new videos). New ones go to the review queue.
import { openDb } from './db.ts';
import { collectHnComments } from './collect.ts';

await collectHnComments(openDb(), Number(process.env.HN_DAYS ?? 730), Number(process.env.LIMIT ?? 400), console.log);
