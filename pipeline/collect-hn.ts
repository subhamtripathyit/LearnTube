// Videos Hacker News upvoted (see collect.ts). New ones go to the review queue.
import { openDb } from './db.ts';
import { collectHn } from './collect.ts';

await collectHn(openDb(), Number(process.env.HN_MIN_POINTS ?? 300), console.log);
