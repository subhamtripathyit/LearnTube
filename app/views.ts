// Server-rendered HTML. Deliberately absent: view counts, comments, autoplay, infinite scroll.
// Layout follows the familiar video-site pattern (sidebar, chip bar, thumbnail grid) so it
// feels natural, but it only ever shows the checked library.
import { TOPICS, LEVELS, fmtTime, type Video, type Pick, type Goal, type Series, type Note } from './library.ts';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const topicName = (t: string) => TOPICS[t] ?? t;
const channelUrl = (c: string) => `/channel/${encodeURIComponent(c)}`;
// A frame from the middle of the video instead of the uploader's designed thumbnail: less clickbait.
const frame = (id: string) => `https://i.ytimg.com/vi/${id}/hq2.jpg`;
type TopicCount = { topic: string; n: number };

// Channel "avatar": first letter on a colour derived from the name (no extra requests).
function avatar(channel: string, size = ''): string {
  let h = 0;
  for (const c of channel) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `<span class="avatar${size}" style="--h:${h}" aria-hidden="true">${esc(channel.replace(/[^\p{L}\p{N}]/gu, '').charAt(0).toUpperCase() || '?')}</span>`;
}

const ICONS = {
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  home: '<path d="M4 10.5 12 4l8 6.5V20h-5.5v-6h-5v6H4z"/>',
  goals: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".6"/>',
  saved: '<path d="M6.5 4h11v16l-5.5-4-5.5 4z"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4"/><path d="M12 8v4.5l3 2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
  log: '<path d="M6 3.5h10.5L19 6v14.5H6z"/><path d="M9 9h7M9 12.5h7M9 16h4"/>',
  library: '<rect x="4" y="4" width="16" height="12" rx="2"/><path d="M7 20h10M10 8.5v3.5l3-1.75z"/>',
};
const when = (sqlUtc: string) => new Date(sqlUtc.replace(' ', 'T') + 'Z');
const dateLabel = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const timeLabel = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const icon = (name: keyof typeof ICONS) =>
  `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

// Sidebar data is set once by the server at start-up.
let sidebar = { topics: [] as TopicCount[], total: 0, channels: 0 };
export function setSidebar(topics: TopicCount[], stats: { n: number; channels: number }) {
  sidebar = { topics, total: stats.n, channels: stats.channels };
}

export function layout(title: string, body: string, q = '', active = ''): string {
  const item = (href: string, label: string, ic: keyof typeof ICONS) =>
    `<a class="side-item${active === href ? ' on' : ''}" href="${href}"${active === href ? ' aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · LearnTube</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap">
<link rel="stylesheet" href="/static/style.css">
<link rel="icon" href="/static/icon.svg">
</head><body>
<header class="top">
  <div class="top-left">
    <button class="icon-btn" type="button" aria-label="Menu" onclick="document.body.classList.toggle('nav-toggled')">${icon('menu')}</button>
    <a class="logo" href="/"><img src="/static/icon.svg" alt="" width="26" height="26"><span>LearnTube</span></a>
  </div>
  <form class="search" action="/search" role="search">
    <input name="q" value="${esc(q)}" placeholder="Search the library" aria-label="Search the library" autocomplete="off">
    <button type="submit" aria-label="Search">${icon('search')}</button>
  </form>
  <div class="top-right"></div>
</header>
<div class="shell">
  <aside class="sidebar" aria-label="Navigation">
    ${item('/', 'Home', 'home')}
    ${item('/goals', 'Goals', 'goals')}
    ${item('/saved', 'Saved', 'saved')}
    ${item('/history', 'History', 'history')}
    ${item('/log', 'Learning log', 'log')}
    ${item('/library', 'Library updates', 'library')}
    <hr>
    <p class="side-head">Topics</p>
    ${sidebar.topics.map((t) => `<a class="side-item small${active === `/topic/${t.topic}` ? ' on' : ''}" href="/topic/${t.topic}"><span>${esc(topicName(t.topic))}</span><em>${t.n}</em></a>`).join('')}
    <hr>
    <p class="side-foot">${sidebar.total} checked videos from ${sidebar.channels} channels. No Shorts, no feed, no comments.</p>
  </aside>
  <div class="scrim" onclick="document.body.classList.remove('nav-toggled')"></div>
  <div class="content">${body}</div>
</div>
</body></html>`;
}

function progressBar(v: Video): string {
  if (v.finished) return '<span class="badge">Watched</span>';
  if (v.position && v.duration) return `<span class="bar"><span style="width:${Math.min(100, (100 * v.position) / v.duration).toFixed(1)}%"></span></span>`;
  return '';
}
const metaLine = (v: Video) =>
  `${esc(v.level[0].toUpperCase() + v.level.slice(1))} · ${esc(topicName(v.topic))}${v.hn_points ? ` · <span class="hn">HN ${v.hn_points}</span>` : ''}`;

function card(v: Video, note = ''): string {
  return `<a class="card" href="/watch/${v.id}" title="${esc(v.summary)}">
  <div class="thumb"><img src="${frame(v.id)}" alt="" loading="lazy">${progressBar(v)}</div>
  <div class="card-info">
    ${avatar(v.channel_title)}
    <div>
      <h3>${esc(v.title)}</h3>
      <p class="meta">${esc(v.channel_title)}</p>
      <p class="meta">${metaLine(v)}</p>
      ${note ? `<p class="note">${esc(note)}</p>` : ''}
    </div>
  </div>
</a>`;
}
// rows: shelves show only whole rows (1 or 2) at any width, like a video site's home page.
const grid = (vs: (Video | Pick)[], rows: 0 | 1 | 2 = 0) =>
  `<div class="grid${rows ? ` rows-${rows}` : ''}">${vs.map((v) => card(v, 'note' in v ? v.note : '')).join('')}</div>`;

// Search results use the long list layout, with the "what you'll learn" summary visible.
const listItem = (v: Video) => `<a class="result" href="/watch/${v.id}">
  <div class="thumb"><img src="${frame(v.id)}" alt="" loading="lazy">${progressBar(v)}</div>
  <div class="result-info">
    <h3>${esc(v.title)}</h3>
    <p class="meta">${metaLine(v)}</p>
    <p class="result-channel">${avatar(v.channel_title, ' xs')}${esc(v.channel_title)}</p>
    <p class="result-summary">${esc(v.summary)}</p>
  </div>
</a>`;

function chipBar(topics: TopicCount[], current?: string): string {
  return `<nav class="chipbar" aria-label="Topics">
    <a class="chip${!current ? ' on' : ''}" href="/">All</a>
    ${topics.map((t) => `<a class="chip${t.topic === current ? ' on' : ''}" href="/topic/${t.topic}">${esc(topicName(t.topic))}</a>`).join('')}
  </nav>`;
}
const shelf = (title: string, link: string, linkText: string, body: string) => `<section class="shelf">
  <div class="shelf-head"><h2>${title}</h2>${link ? `<a href="${link}">${linkText}</a>` : ''}</div>${body}
</section>`;

export function home(_stats: { n: number; channels: number }, topics: TopicCount[],
  shelves: (TopicCount & { videos: Video[] })[], cont: Pick[], forYou: Pick[], hasGoals: boolean, fresh: Video[] = []): string {
  return layout('Home', `${chipBar(topics)}
<main class="page">
  ${cont.length ? shelf('Continue learning', '/history', 'History', grid(cont, 1)) : ''}
  ${forYou.length ? shelf('For you', '/goals', hasGoals ? 'Edit goals' : 'Set goals', grid(forYou, 2))
    : hasGoals ? '' : `<a class="prompt" href="/goals"><strong>What are you learning right now?</strong><span>Set a goal and this page puts the right videos first.</span></a>`}
  ${fresh.length ? shelf('New in the library', '/library', 'Library updates', grid(fresh, 1)) : ''}
  ${shelves.map((s) => shelf(esc(topicName(s.topic)), `/topic/${s.topic}`, `See all ${s.n}`, grid(s.videos, 1))).join('')}
</main>`, '', '/');
}

export function topic(t: string, level: string | null, page: number, pages: number, total: number,
  videos: Video[], topics: TopicCount[]): string {
  const href = (lv: string | null, p = 1) => `/topic/${t}?${new URLSearchParams({ ...(lv ? { level: lv } : {}), ...(p > 1 ? { page: String(p) } : {}) })}`;
  const levels = [null, ...LEVELS].map((lv) =>
    `<a class="chip${lv === level ? ' on' : ''}" href="${href(lv)}">${lv ? lv[0].toUpperCase() + lv.slice(1) : 'All levels'}</a>`).join('');
  const pager = pages > 1 ? `<nav class="pager">
    ${page > 1 ? `<a class="pill" href="${href(level, page - 1)}">Previous</a>` : '<span></span>'}
    <span>Page ${page} of ${pages}</span>
    ${page < pages ? `<a class="pill" href="${href(level, page + 1)}">Next</a>` : '<span></span>'}
  </nav>` : '';
  return layout(topicName(t), `${chipBar(topics, t)}
<main class="page">
  <div class="page-head"><h1>${esc(topicName(t))}</h1><p>${total} video${total === 1 ? '' : 's'}</p></div>
  <nav class="chips-inline" aria-label="Level">${levels}</nav>
  ${videos.length ? grid(videos) : '<p class="empty">Nothing at this level yet.</p>'}
  ${pager}
</main>`, '', `/topic/${t}`);
}

export function search(q: string, results: Video[]): string {
  const body = !q ? '<p class="empty">Type something to search titles, summaries and channels.</p>'
    : results.length ? `<div class="results">${results.map(listItem).join('')}</div>`
    : `<p class="empty">Nothing in the library matches “${esc(q)}”. That's by design: only checked videos are here.</p>`;
  return layout(q ? `Search: ${q}` : 'Search', `<main class="page narrow-results">
  ${q ? `<p class="results-count">${results.length} result${results.length === 1 ? '' : 's'} for “${esc(q)}”</p>` : ''}
  ${body}
</main>`, q);
}

const rowItem = (v: Video, extra = '') => `<a class="row${extra}" href="/watch/${v.id}">
  <span class="row-thumb"><img src="${frame(v.id)}" alt="" loading="lazy">${progressBar(v)}</span>
  <span class="row-info"><strong>${esc(v.title)}</strong><small>${esc(v.channel_title)}</small><small>${esc(v.level[0].toUpperCase() + v.level.slice(1))}</small></span>
</a>`;

export const noteItem = (n: Note) => {
  const d = when(n.created_at);
  return `<li data-note="${n.id}"><p>${esc(n.text)}</p><small>${esc(dateLabel(d))}, ${esc(timeLabel(d))} · <button type="button" class="link" data-del="${n.id}">Delete</button></small></li>`;
};

export function watch(v: Video, series: Series | null, next: Video | null, related: Video[], sameChannel: Video[],
  notes: Note[] = []): string {
  const ends = [...(next ? [next] : []), ...related.filter((r) => r.id !== next?.id)].slice(0, 3);
  const resumeAt = !v.finished && v.position && v.position >= 30 ? Math.floor(v.position) : 0;
  const pressed = (b: boolean) => `aria-pressed="${b}"`;
  const seriesPanel = series ? `<section class="series">
    <div class="series-head"><strong>${esc(series.name)}</strong><span>${esc(v.channel_title)} · ${series.index + 1} / ${series.parts.length}</span></div>
    <div class="series-list">${series.parts.map((p, i) => `<a class="series-item${p.id === v.id ? ' current' : ''}" href="/watch/${p.id}">
      <span class="series-n">${p.id === v.id ? '▶' : p.finished ? '✓' : i + 1}</span>
      <span class="row-thumb"><img src="${frame(p.id)}" alt="" loading="lazy">${progressBar(p)}</span>
      <span class="series-title">${esc(p.title)}</span></a>`).join('')}</div>
  </section>` : '';
  return layout(v.title, `<main class="watch">
  <div class="main-col">
    ${v.feedback === 'hidden' ? `<p class="notice">You hid this video, so it won't appear anywhere in your library. Use “Not for me” again to undo.</p>` : ''}
    <div class="player">
      <div id="player" data-id="${v.id}" data-start="${resumeAt}"></div>
      <div class="endscreen" id="endscreen" hidden>
        <p class="end-title">Finished. ${next ? 'Up next:' : `Next on ${esc(topicName(v.topic).toLowerCase())}:`}</p>
        <div class="end-grid">${ends.map((n, i) => `<a href="/watch/${n.id}"><img src="${frame(n.id)}" alt=""><span>${i === 0 && next ? '<em>Next part</em> ' : ''}${esc(n.title)}</span></a>`).join('')}</div>
        <div class="end-actions"><button type="button" id="write-note">Write what you learned</button><button type="button" id="replay">Watch again</button></div>
      </div>
    </div>
    <h1 class="watch-title">${esc(v.title)}</h1>
    <div class="watch-bar">
      <a class="owner" href="${channelUrl(v.channel_title)}">${avatar(v.channel_title, ' lg')}<span><strong>${esc(v.channel_title)}</strong><small>${esc(topicName(v.topic))}</small></span></a>
      <div class="actions" id="actions" data-id="${v.id}">
        <button type="button" data-act="helped" ${pressed(v.feedback === 'helped')}><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11v9H4v-9zm0 0 4-7c1.5 0 2.5 1 2.2 2.6L12.8 10H19a1.6 1.6 0 0 1 1.6 1.9l-1.4 6.6A2 2 0 0 1 17.3 20H7"/></svg>This helped</button>
        <button type="button" data-act="saved" ${pressed(!!v.saved)}>${icon('saved')}Save</button>
        <button type="button" data-act="hidden" ${pressed(v.feedback === 'hidden')}><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="m6.5 6.5 11 11"/></svg>Not for me</button>
      </div>
    </div>
    <div class="about">
      <p class="about-meta">${metaLine(v)}${resumeAt ? ` · <span id="resume">Resuming from ${fmtTime(resumeAt)} · <button type="button" id="startover">Start over</button></span>` : ''}</p>
      <p class="about-label">What you'll learn</p>
      <p>${esc(v.summary)}</p>
      ${v.hn_points && v.hn_story_id ? `<p class="hn-link"><a href="https://news.ycombinator.com/item?id=${esc(v.hn_story_id)}" target="_blank" rel="noopener">Read the Hacker News discussion</a> (${v.hn_points} points)</p>` : ''}
    </div>
    <section class="notes" id="notes">
      <div class="notes-head"><h2>What did you learn?</h2><a href="/log">Learning log</a></div>
      <form id="note-form" class="note-form">
        <textarea name="text" rows="2" maxlength="1000" placeholder="In your own words, one or two lines…" aria-label="What did you learn?"></textarea>
        <div class="note-form-row"><small>Notes go to your learning log and count like “This helped”.</small><button type="submit" class="primary">Save note</button></div>
      </form>
      <ul class="note-list" id="note-list">${notes.map(noteItem).join('')}</ul>
    </section>
  </div>
  <aside class="side-col">
    ${seriesPanel}
    <p class="side-label">Next on ${esc(topicName(v.topic).toLowerCase())}</p>
    ${related.map((r) => rowItem(r)).join('')}
    ${sameChannel.length ? `<p class="side-label">More from ${esc(v.channel_title)}</p>${sameChannel.map((r) => rowItem(r)).join('')}` : ''}
  </aside>
</main>
<script src="/static/watch.js"></script>`);
}

export function channel(name: string, videos: Video[]): string {
  return layout(name, `<main class="page">
  <div class="channel-head">${avatar(name, ' xl')}<div><h1>${esc(name)}</h1><p>${videos.length} video${videos.length === 1 ? '' : 's'} in the library</p></div></div>
  ${grid(videos)}
</main>`);
}

export function goals(list: Goal[], topics: TopicCount[]): string {
  const items = list.map((g) => `<li>
    <span><strong>${esc(topicName(g.topic))}</strong>${g.level ? ` · ${esc(g.level)}` : ' · any level'}${g.keywords ? ` · focus on “${esc(g.keywords)}”` : ''}</span>
    <form method="post" action="/goals/${g.id}/delete"><button type="submit" class="link">Remove</button></form>
  </li>`).join('');
  return layout('Goals', `<main class="page narrow">
  <div class="page-head"><h1>Your goals</h1></div>
  <p class="lede">Goals decide what goes first in “For you” on the home page. The library itself doesn't change: nothing unchecked gets in, and nothing disappears.</p>
  ${list.length ? `<ul class="goal-list">${items}</ul>` : '<p class="empty small">No goals yet.</p>'}
  <form class="goal-form" method="post" action="/goals">
    <h2>Add a goal</h2>
    <label>Topic
      <select name="topic" required>${topics.map((t) => `<option value="${t.topic}">${esc(topicName(t.topic))} (${t.n})</option>`).join('')}</select>
    </label>
    <label>Level
      <select name="level"><option value="">Any level</option>${LEVELS.map((l) => `<option value="${l}">${l[0].toUpperCase() + l.slice(1)}</option>`).join('')}</select>
    </label>
    <label class="wide">Focus on (optional)
      <input name="keywords" maxlength="80" placeholder="e.g. raft consensus, transformers, redis internals">
    </label>
    <button type="submit" class="primary">Add goal</button>
  </form>
</main>`, '', '/goals');
}

export function saved(list: Video[]): string {
  return layout('Saved', `<main class="page">
  <div class="page-head"><h1>Saved for later</h1>${list.length ? `<p>${list.length}</p>` : ''}</div>
  ${list.length ? grid(list) : '<p class="empty">Nothing saved. Use “Save” on any video.</p>'}
</main>`, '', '/saved');
}

export function history(list: Video[], hidden: Video[]): string {
  return layout('History', `<main class="page">
  <div class="page-head"><h1>History</h1>${list.length ? `<p>${list.length} watched or started</p>
    <form method="post" action="/history/clear" onsubmit="return confirm('Clear your watch history? Progress and “continue learning” will reset.')"><button type="submit" class="pill">Clear history</button></form>` : ''}</div>
  ${list.length ? grid(list) : '<p class="empty">Nothing watched yet.</p>'}
  ${hidden.length ? `<div class="page-head"><h2>Hidden</h2><p>Marked “Not for me”</p></div>
  <ul class="goal-list">${hidden.map((v) => `<li><span><a href="/watch/${v.id}">${esc(v.title)}</a> · ${esc(v.channel_title)}</span>
    <form method="post" action="/hidden/${v.id}/unhide"><button type="submit" class="link">Unhide</button></form></li>`).join('')}</ul>` : ''}
</main>`, '', '/history');
}

export function learningLog(notes: Note[]): string {
  const byDay = new Map<string, Note[]>();
  for (const n of notes) {
    const day = dateLabel(when(n.created_at));
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push(n);
  }
  const videos = new Set(notes.map((n) => n.video_id)).size;
  return layout('Learning log', `<main class="page narrow">
  <div class="page-head"><h1>Learning log</h1>${notes.length ? `<p>${notes.length} note${notes.length === 1 ? '' : 's'} from ${videos} video${videos === 1 ? '' : 's'}</p>` : ''}</div>
  ${!notes.length ? '<p class="empty">No notes yet. Under any video, write a line or two about what you learned and it will show up here.</p>'
    : [...byDay].map(([day, list]) => `<section class="log-day"><h2>${esc(day)}</h2>
      ${list.map((n) => `<article class="log-entry">
        <a class="log-thumb" href="/watch/${n.video_id}#notes"><img src="${frame(n.video_id)}" alt="" loading="lazy"></a>
        <div>
          <p class="log-text">${esc(n.text)}</p>
          <p class="meta"><a href="/watch/${n.video_id}#notes">${esc(n.title)}</a> · ${esc(n.channel_title)}${n.topic ? ` · ${esc(topicName(n.topic))}` : ''} · ${esc(timeLabel(when(n.created_at)))}</p>
        </div>
      </article>`).join('')}</section>`).join('')}
</main>`, '', '/log');
}

type LibraryState = {
  total: number; lastRefresh: string | null; refreshing: boolean; queueCount: number;
  queue: { id: string; title: string; channel_title: string; hn_points: number | null; from_seed: number; added_by_you: number }[];
  additions: { id: string; title: string; channel_title: string; is_learning: number | null; reason: string | null }[];
  channels: { id: string; title: string }[]; msg: string;
};
export function library(s: LibraryState): string {
  const last = s.lastRefresh ? when(s.lastRefresh) : null;
  const source = (q: LibraryState['queue'][number]) =>
    q.added_by_you ? 'added by you' : q.from_seed ? 'trusted channel' : q.hn_points ? `HN ${q.hn_points}` : '';
  const status = (a: LibraryState['additions'][number]) => a.is_learning == null
    ? '<span class="status wait">Waiting for review</span>'
    : a.is_learning ? `<a class="status ok" href="/watch/${a.id}">In the library</a>`
    : `<span class="status no">Didn't pass: ${esc(a.reason ?? 'not a learning video')}</span>`;
  return layout('Library updates', `<main class="page narrow">
  <div class="page-head"><h1>Library updates</h1><p>${s.total} videos in the library</p></div>
  ${s.msg ? `<p class="flash" role="status">${esc(s.msg)}</p>` : ''}

  <section class="panel">
    <div class="panel-row">
      <div><h2>Daily refresh</h2>
        <p class="meta">${s.refreshing ? 'Refreshing now…' : last ? `Last checked ${esc(dateLabel(last))}, ${esc(timeLabel(last))}` : 'Not checked yet'}.
        New uploads from trusted channels and new Hacker News favourites are checked once a day while the app is open.</p></div>
      <form method="post" action="/library/refresh"><button type="submit" class="pill"${s.refreshing ? ' disabled' : ''}>Check now</button></form>
    </div>
  </section>

  <section class="panel">
    <h2>Waiting for review <span class="count">${s.queueCount}</span></h2>
    ${s.queueCount ? `<p class="meta">These aren't in the library yet. Each one gets the same strict learning check. To run it, ask Claude in this project: <strong>“label the new videos”</strong>.</p>
    <ul class="queue">${s.queue.map((q) => `<li><span class="q-title">${esc(q.title)}</span><span class="meta">${esc(q.channel_title)}${source(q) ? ` · ${esc(source(q))}` : ''}</span></li>`).join('')}</ul>
    ${s.queueCount > s.queue.length ? `<p class="meta">…and ${s.queueCount - s.queue.length} more.</p>` : ''}`
    : '<p class="meta">Nothing waiting. Everything collected so far has been checked.</p>'}
  </section>

  <section class="panel">
    <h2>Add something</h2>
    <p class="meta">Anything you add still has to pass the learning check. Shorts are never accepted.</p>
    <form class="add-form" method="post" action="/library/add-video">
      <label for="add-video">A video</label>
      <div class="add-row"><input id="add-video" name="url" required placeholder="https://www.youtube.com/watch?v=…"><button type="submit" class="pill">Add video</button></div>
    </form>
    <form class="add-form" method="post" action="/library/add-channel">
      <label for="add-channel">A channel you trust</label>
      <div class="add-row"><input id="add-channel" name="url" required placeholder="@handle or channel link"><button type="submit" class="pill">Add channel</button></div>
    </form>
  </section>

  ${s.additions.length || s.channels.length ? `<section class="panel">
    <h2>Your additions</h2>
    ${s.channels.length ? `<p class="meta">Channels: ${s.channels.map((c) => `<a href="/channel/${encodeURIComponent(c.title)}">${esc(c.title)}</a>`).join(', ')}</p>` : ''}
    ${s.additions.length ? `<ul class="queue">${s.additions.map((a) => `<li><span class="q-title">${esc(a.title)}</span><span class="meta">${esc(a.channel_title)} · ${status(a)}</span></li>`).join('')}</ul>` : ''}
  </section>` : ''}
</main>`, '', '/library');
}

export const notFound = () => layout('Not found', `<main class="page">
  <div class="page-head"><h1>Not in the library</h1></div>
  <p class="empty">Either this page doesn't exist, or the video didn't pass the learning check. <a href="/">Back to the library</a></p>
</main>`);
