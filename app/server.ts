// LearnTube local server: plain node:http, server-rendered HTML, no dependencies.
// Binds to 127.0.0.1 only: your goals and history never leave this machine.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { openDb, ROOT } from '../pipeline/db.ts';
import { createLibrary, TOPICS, LEVELS } from './library.ts';
import { refresh, addVideo, addChannel } from '../pipeline/collect.ts';
import * as view from './views.ts';

const PORT = Number(process.env.PORT ?? 4321);
const PAGE_SIZE = 24;
const db = openDb();
const lib = createLibrary(db);
view.setSidebar(lib.topics(), lib.stats());

// ---- Daily refresh: runs by itself while the app is open (checked hourly) ----
let refreshing: Promise<unknown> | null = null;
function runRefresh() {
  refreshing ??= refresh(db)
    .then((r) => console.log(`refresh: ${r.added} new videos waiting for review`))
    .catch((e) => console.error('refresh failed:', e.message))
    .finally(() => { refreshing = null; });
  return refreshing;
}
function refreshIfDue() {
  const last = lib.meta('last_refresh');
  if (!last || Date.now() - Date.parse(last.replace(' ', 'T') + 'Z') > 24 * 3600_000) runRefresh();
}
const STATIC = resolve(ROOT, 'app/static');
const MIME: Record<string, string> = { '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const VIDEO_ID = /^[\w-]{11}$/;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 16_384) { req.destroy(); fail(new Error('body too large')); } });
    req.on('end', () => ok(body));
    req.on('error', fail);
  });
}
async function readFields(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  if ((req.headers['content-type'] ?? '').includes('application/json') || raw.startsWith('{')) {
    try { return JSON.parse(raw); } catch { return {}; }
  }
  return Object.fromEntries(new URLSearchParams(raw));
}
// Writes must come from this app's own pages, not from some other website you have open.
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  return !origin || origin === `http://localhost:${PORT}` || origin === `http://127.0.0.1:${PORT}`;
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  const path = decodeURIComponent(url.pathname);
  const html = (status: number, body: string) => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  };
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const redirect = (to: string) => { res.writeHead(303, { Location: to }); res.end(); };
  const notFound = () => html(404, view.notFound());
  let m;
  // New labels imported while the server runs? Rebuild search/series and the sidebar counts.
  if (lib.sync()) view.setSidebar(lib.topics(), lib.stats());

  if (req.method === 'POST') {
    if (!sameOrigin(req)) return json(403, { error: 'cross-origin write refused' });
    const f = await readFields(req);
    const id = String(f.id ?? '');

    if (path === '/api/progress' || path === '/api/feedback' || path === '/api/saved') {
      if (!VIDEO_ID.test(id) || !lib.get(id)) return json(404, { error: 'not in library' });
      if (path === '/api/progress') {
        const pos = Number(f.position), dur = f.duration == null ? null : Number(f.duration);
        if (!Number.isFinite(pos) || pos < 0) return json(400, { error: 'bad position' });
        lib.setProgress(id, pos, dur != null && Number.isFinite(dur) ? dur : null, f.ended === true);
      } else if (path === '/api/feedback') {
        const kind = f.kind === 'helped' || f.kind === 'hidden' ? f.kind : null;
        lib.setFeedback(id, kind);
      } else {
        lib.setSaved(id, f.saved === true);
      }
      return json(200, { ok: true });
    }
    if (path === '/api/notes') {
      const text = String(f.text ?? '').trim().slice(0, 1000);
      if (!VIDEO_ID.test(id) || !lib.get(id)) return json(404, { error: 'not in library' });
      if (!text) return json(400, { error: 'empty note' });
      return json(200, lib.addNote(id, text));
    }
    if (path === '/api/notes/delete') { lib.deleteNote(Number(f.noteId)); return json(200, { ok: true }); }
    if (path === '/library/refresh') {
      await runRefresh();
      return redirect(`/library?msg=${encodeURIComponent(`Refreshed. ${lib.queueCount()} video(s) waiting for review.`)}`);
    }
    if (path === '/library/add-video' || path === '/library/add-channel') {
      const input = String(f.url ?? '').trim().slice(0, 300);
      let msg: string;
      if (path === '/library/add-video') {
        const r = await addVideo(db, input);
        const label = r.ok ? db.prepare('SELECT is_learning, reason FROM labels WHERE video_id = ?').get(r.id) as
          { is_learning: number; reason: string | null } | undefined : undefined;
        msg = !r.ok ? r.error
          : label?.is_learning ? `“${r.title}” is already in the library.`
          : label ? `“${r.title}” was already checked and didn't pass (${label.reason ?? 'not a learning video'}).`
          : `Added “${r.title}”. It will appear once it passes the learning check.`;
      } else {
        const r = await addChannel(db, input);
        msg = !r.ok ? r.error : `${r.already ? 'Already following' : 'Added'} ${r.title}. ${r.queued} new video(s) waiting for review.`;
      }
      return redirect(`/library?msg=${encodeURIComponent(msg)}`);
    }
    if (path === '/goals') {
      const topic = String(f.topic ?? ''), level = String(f.level ?? '');
      const keywords = String(f.keywords ?? '').trim().slice(0, 80);
      if (TOPICS[topic]) lib.addGoal(topic, LEVELS.includes(level) ? level : null, keywords || null);
      return redirect('/goals');
    }
    if ((m = path.match(/^\/goals\/(\d+)\/delete$/))) { lib.removeGoal(Number(m[1])); return redirect('/goals'); }
    if (path === '/history/clear') { lib.clearHistory(); return redirect('/history'); }
    if ((m = path.match(/^\/hidden\/([\w-]{11})\/unhide$/))) { lib.setFeedback(m[1], null); return redirect('/history'); }
    return json(404, { error: 'unknown action' });
  }

  if (path.startsWith('/static/')) {
    const file = resolve(STATIC, path.slice('/static/'.length));
    if (!file.startsWith(STATIC) || !existsSync(file)) return notFound();
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
    return res.end(readFileSync(file));
  }

  if (path === '/') {
    const goals = lib.goals();
    const goalTopics = new Set(goals.map((g) => g.topic));
    const topics = lib.topics();
    // Topics you're working towards come first; the rest keep their order.
    const ordered = [...topics.filter((t) => goalTopics.has(t.topic)), ...topics.filter((t) => !goalTopics.has(t.topic))];
    const shelves = ordered.map((t) => ({ ...t, videos: lib.topPerTopic(t.topic, 4) }));
    const cont = lib.continueLearning(4);
    const forYou = lib.forYou(8, new Set(cont.map((c) => c.id)));
    return html(200, view.home(lib.stats(), topics, shelves, cont, forYou, goals.length > 0, lib.newThisWeek(8)));
  }

  if ((m = path.match(/^\/topic\/([\w-]+)$/)) && TOPICS[m[1]]) {
    const level = LEVELS.includes(url.searchParams.get('level') ?? '') ? url.searchParams.get('level') : null;
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const { total, videos } = lib.byTopic(m[1], level, page, PAGE_SIZE);
    return html(200, view.topic(m[1], level, page, Math.max(1, Math.ceil(total / PAGE_SIZE)), total, videos, lib.topics()));
  }

  if (path === '/search') {
    const q = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
    return html(200, view.search(q, q ? lib.search(q) : []));
  }

  if ((m = path.match(/^\/watch\/([\w-]{11})$/))) {
    const v = lib.get(m[1]);
    if (!v) return notFound();                 // not in the library = not watchable here
    return html(200, view.watch(v, lib.series(v.id), lib.nextInSeries(v.id), lib.related(v, 8),
      lib.fromChannel(v.channel_title, v.id, 4), lib.notesFor(v.id)));
  }

  if ((m = path.match(/^\/channel\/(.+)$/))) {
    const videos = lib.fromChannel(m[1], null, 100);
    if (!videos.length) return notFound();
    return html(200, view.channel(m[1], videos));
  }

  if (path === '/goals') return html(200, view.goals(lib.goals(), lib.topics()));
  if (path === '/saved') return html(200, view.saved(lib.savedList()));
  if (path === '/history') return html(200, view.history(lib.history(100), lib.hiddenList()));
  if (path === '/log') return html(200, view.learningLog(lib.log()));
  if (path === '/library') return html(200, view.library({
    total: lib.stats().n, lastRefresh: lib.meta('last_refresh'), refreshing: !!refreshing,
    queueCount: lib.queueCount(), queue: lib.queue(100), additions: lib.yourAdditions(),
    channels: lib.yourChannels(), msg: (url.searchParams.get('msg') ?? '').slice(0, 300),
  }));

  notFound();
}

const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(view.layout('Error', '<main class="wrap"><h1>Something broke</h1><p>Check the server log.</p></main>'));
    }
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`LearnTube on http://localhost:${PORT}  (${lib.stats().n} videos)`);
  if (!process.env.NO_AUTO_REFRESH) {
    refreshIfDue();
    setInterval(refreshIfDue, 3600_000).unref();
  }
});
