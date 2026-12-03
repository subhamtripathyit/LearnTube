// Official YouTube IFrame player, privacy-enhanced host. When the video ends we cover
// YouTube's own end screen (its suggestions lead back into the feed) with ours,
// which only offers library videos. Nothing autoplays into the next video.
// Progress is saved to the local server so "continue learning" can resume you.
(function () {
  const el = document.getElementById('player');
  const end = document.getElementById('endscreen');
  if (!el) return;
  const id = el.dataset.id;
  const start = Number(el.dataset.start) || 0;
  const post = (path, body) => fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...body }),
  });

  // ---- This helped / Save for later / Not for me ----
  const actions = document.getElementById('actions');
  actions?.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.disabled = true;
    try {
      const res = act === 'saved'
        ? await post('/api/saved', { saved: on })
        : await post('/api/feedback', { kind: on ? act : null });
      if (!res.ok) return;
      b.setAttribute('aria-pressed', String(on));
      if (act !== 'saved') {         // "helped" and "not for me" are mutually exclusive
        for (const other of actions.querySelectorAll('[data-act=helped],[data-act=hidden]'))
          if (other !== b) other.setAttribute('aria-pressed', 'false');
      }
      if (act === 'hidden') {
        sendNow();
        location.reload();           // re-render with (or without) the "hidden" notice
      }
    } finally { b.disabled = false; }
  });

  // ---- Player and progress ----
  let player = null, timer = null;
  const snapshot = (ended) => {
    if (!player || !player.getCurrentTime) return null;
    const position = player.getCurrentTime();
    if (!ended && position < 1) return null;
    return { id, position, duration: player.getDuration() || null, ended };
  };
  const sendNow = (ended = false) => {
    const s = snapshot(ended);
    if (s) post('/api/progress', s);
  };
  // On leaving the page, fetch may be cancelled; sendBeacon is delivered anyway.
  window.addEventListener('pagehide', () => {
    const s = snapshot(false);
    if (s) navigator.sendBeacon('/api/progress', new Blob([JSON.stringify(s)], { type: 'application/json' }));
  });

  window.onYouTubeIframeAPIReady = function () {
    player = new YT.Player('player', {
      host: 'https://www.youtube-nocookie.com',
      videoId: id,
      playerVars: { rel: 0, modestbranding: 1, iv_load_policy: 3, playsinline: 1, autoplay: 1, ...(start ? { start } : {}) },
      events: {
        onStateChange(e) {
          clearInterval(timer);
          if (e.data === YT.PlayerState.PLAYING) {
            end.hidden = true;
            timer = setInterval(() => sendNow(), 10000);
          } else if (e.data === YT.PlayerState.PAUSED) {
            sendNow();
          } else if (e.data === YT.PlayerState.ENDED) {
            sendNow(true);
            end.hidden = false;
          }
        },
      },
    });
    document.getElementById('replay').addEventListener('click', () => {
      end.hidden = true;
      player.seekTo(0, true);
      player.playVideo();
    });
    document.getElementById('startover')?.addEventListener('click', () => {
      player.seekTo(0, true);
      player.playVideo();
      document.getElementById('resume').hidden = true;
    });
  };

  // ---- Learning log: "What did you learn?" ----
  const form = document.getElementById('note-form');
  const list = document.getElementById('note-list');
  const escapeHtml = (t) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = form.elements.text;
    const text = box.value.trim();
    if (!text) return box.focus();
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      const res = await post('/api/notes', { text });
      if (!res.ok) return;
      const n = await res.json();
      const when = new Date(n.created_at.replace(' ', 'T') + 'Z');
      list.insertAdjacentHTML('beforeend', `<li data-note="${n.id}"><p>${escapeHtml(n.text)}</p><small>${when.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, ${when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · <button type="button" class="link" data-del="${n.id}">Delete</button></small></li>`);
      box.value = '';
    } finally { btn.disabled = false; }
  });
  list?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b || !confirm('Delete this note?')) return;
    const res = await post('/api/notes/delete', { noteId: Number(b.dataset.del) });
    if (res.ok) b.closest('li').remove();
  });
  document.getElementById('write-note')?.addEventListener('click', () => {
    document.getElementById('notes').scrollIntoView({ behavior: 'smooth', block: 'center' });
    form.elements.text.focus({ preventScroll: true });
  });

  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(s);
})();
