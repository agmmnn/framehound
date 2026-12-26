// Loaded by the background script into frames where watch.js found a video.
// Shows a small download button just outside the video under the pointer, opens
// its quality menu, and collects hints that help match the video to the stream
// the page loaded (see offscreen.js for the matching itself).
//
// Rules that keep pages fast: only the video in use is placed, nothing runs
// while scrolling (the bar is part of the document and moves with it),
// and the page's DOM is never observed.
(() => {
  if (window.__fhOverlay || !window.__fhVideos) return;

  const watch = window.__fhVideos;
  const MIN_W = 180;
  const MIN_H = 100;
  const SHOW_SCAN = false; // the scan button next to download, off for now
  const YOUTUBE = /(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/.test(location.hostname);
  const ICONS = {
    download: '<path d="M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5M5 19.5h14"/>',
    sound: '<path d="M9 17.5V6l10-2v11.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>',
    scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8m8 0h2.5A1.5 1.5 0 0 1 20 5.5V8m0 8v2.5a1.5 1.5 0 0 1-1.5 1.5H16m-8 0H5.5A1.5 1.5 0 0 1 4 18.5V16"/><circle cx="11.5" cy="11.5" r="3.2"/><path d="m14 14 2.5 2.5"/>',
    stop: '<rect x="8.5" y="8.5" width="7" height="7" rx="1.2" fill="currentColor" stroke="none"/>',
    done: '<path d="m6 12.5 4 4 8-9"/>',
  };
  // The button is a strip along the video's edge: upright at the sides, lying
  // down with a label above, below or inside.
  const THICK = 32;
  const TALL = 64;
  const WIDE = 82;
  const CSS = `
    :host { all: initial; }
    [hidden] { display: none !important; }
    .bar { --ease-out: cubic-bezier(.23, 1, .32, 1); position: absolute; left: 0; top: 0;
      font: 500 12.5px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: #fff; -webkit-font-smoothing: antialiased; }
    /* Dark on light pages, light on dark ones; the outer hairline keeps it
       visible when the guess about the background is wrong. */
    .pill { --ink: #fff; --hover: #34363c; display: flex; border-radius: 10px; background: #1d1e22; color: var(--ink);
      box-shadow: 0 0 0 1px rgb(255 255 255 / .45), 0 2px 8px rgb(0 0 0 / .22); transition: opacity .12s ease; }
    @starting-style { .pill { opacity: 0; } }
    .bar.light .pill { --ink: #17181b; --hover: #dcdde1; background: #fff; box-shadow: 0 0 0 1px rgb(0 0 0 / .3), 0 2px 8px rgb(0 0 0 / .3); }
    .bar.vertical .pill { flex-direction: column; }
    button { all: unset; box-sizing: border-box; cursor: pointer; }
    .icon { display: flex; align-items: center; justify-content: center; gap: 5px; width: ${WIDE}px; height: ${THICK}px; border-radius: 10px;
      font-weight: 600; font-variant-numeric: tabular-nums; transition: transform .14s var(--ease-out), background-color .12s ease; }
    .bar.vertical .icon { flex-direction: column; gap: 3px; width: ${THICK}px; height: ${TALL}px; }
    .bar.vertical .text { font-size: 10.5px; line-height: 1; }
    .text:empty, .bar.vertical:not(.busy) .text { display: none; }
    .glyph { position: relative; display: grid; place-items: center; width: 22px; height: 22px; }
    .icon.dl svg { width: 19px; height: 19px; stroke-width: 2.2; }
    .icon:active { transform: scale(.96); }
    .icon:focus-visible { box-shadow: 0 0 0 3px #5b84e6; }
    svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
    .icon.dl .ring { position: absolute; inset: 0; width: 22px; height: 22px; stroke-width: 3.4; transform: rotate(-90deg); }
    .ring circle:first-child { opacity: .22; }
    .ring .value { stroke-dasharray: 100; transition: stroke-dashoffset .25s linear; }
    .ring.wait { animation: spin .8s linear infinite; }
    @keyframes spin { to { transform: rotate(270deg); } }

    .pop { position: absolute; width: max-content; max-width: 240px; box-sizing: border-box; padding: 8px 11px; border-radius: 12px;
      background: #1d1e22; box-shadow: inset 0 0 0 1px rgb(255 255 255 / .18), 0 12px 32px rgb(0 0 0 / .32);
      transform-origin: var(--x) var(--y); transition: opacity .16s var(--ease-out), transform .16s var(--ease-out); }
    @starting-style { .pop { opacity: 0; transform: scale(.96); } }
    .bar.keyboard .pop { transition: none; }
    .pop.below { top: calc(100% + 6px); --y: 0; } .pop.above { bottom: calc(100% + 6px); --y: 100%; }
    .pop.start { left: 0; --x: 0; } .pop.end { right: 0; --x: 100%; }
    .menu { width: 184px; padding: 5px; }
    .menu.wide { width: 240px; }
    .rows { max-height: 224px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none; }
    .row { display: flex; align-items: center; gap: 8px; width: 100%; height: 32px; padding: 0 9px; border-radius: 8px; }
    .row:active { background: rgb(255 255 255 / .16); }
    .row:focus-visible { background: rgb(255 255 255 / .1); }
    .row .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row .size { color: #9b9ca3; font-weight: 400; font-variant-numeric: tabular-nums; }
    .row .tag { padding: 1px 5px; border-radius: 5px; font-size: 10px; font-weight: 600; background: rgb(255 255 255 / .1); color: #c9cad0; }
    .row svg { width: 15px; height: 15px; }
    .line { height: 1px; margin: 5px 9px; background: rgb(255 255 255 / .08); }
    .head { padding: 6px 9px; color: #9b9ca3; font-weight: 400; }
    .bone { height: 8px; margin: 12px 9px; border-radius: 4px; background: rgb(255 255 255 / .12); animation: pulse .8s ease-in-out infinite alternate; }
    @keyframes pulse { to { opacity: .45; } }
    @media (hover: hover) and (pointer: fine) {
      .icon:hover { background: var(--hover); }
      .row:hover { background: rgb(255 255 255 / .1); }
    }
    @media (prefers-reduced-motion: reduce) {
      .icon:active { transform: none; }
      .ring.wait { animation-duration: 3s; }
      @starting-style { .pop { transform: none; } }
    }
  `;

  const items = new Map(); // visible video -> bar state
  const jobs = new Map(); // job id -> bar state
  let host = null;
  let layer = null;
  let enabled = false;
  let timer = null;
  let seen = null; // IntersectionObserver
  let sizes = null; // ResizeObserver
  let hiddenUntil = 0;

  const parentOf = (node) => node.assignedSlot ?? node.parentElement ?? node.getRootNode()?.host ?? null;

  function chain(node, limit = 60) {
    const out = [];
    for (let n = node; n && out.length < limit; n = parentOf(n)) out.push(n);
    return out;
  }

  // ---------- hints for matching ----------

  const MEDIA_URL = /\.(m3u8|mpd|mp4|m4v|webm|mov)(?=$|[?#&/])/i;

  function absolute(url) {
    try {
      const u = new URL(url, document.baseURI);
      return /^https?:$/.test(u.protocol) ? u.href : null;
    } catch {
      return null;
    }
  }

  /** Long id-looking strings; the same id usually appears in the stream URL. */
  function idsIn(text) {
    return (String(text).match(/[A-Za-z0-9_-]{8,}/g) ?? []).filter((t) => /\d/.test(t) && t.length <= 80);
  }

  function describe(video) {
    const candidates = new Map();
    const add = (url, from) => {
      const abs = url && absolute(url);
      if (abs && !candidates.has(abs)) candidates.set(abs, { url: abs, from });
    };
    const ids = new Set();

    add(video.currentSrc, 'direct');
    add(video.getAttribute('src'), 'direct');
    for (const s of video.querySelectorAll('source')) add(s.src, 'element');
    idsIn(video.poster).forEach((t) => ids.add(t));

    // Walk up while the container still belongs to this video alone.
    const all = watch.all();
    for (const el of chain(video, 14)) {
      if (el === document.body || el === document.documentElement) break;
      if (all.some((v) => v !== video && el.contains(v))) break;
      const nodes = [el, ...el.querySelectorAll('a[href], [data-id], [data-video-id], [data-src], [poster]')].slice(0, 60);
      for (const n of nodes) {
        for (const { name, value } of n.attributes) {
          if (name === 'class' || name === 'style' || value.length > 20000) continue;
          if (MEDIA_URL.test(value)) {
            if (/^\S+$/.test(value)) add(value, 'element');
            else for (const url of urlsIn(value)) add(url, 'element');
          }
          if (/^(href|id|poster|src|data-)/.test(name) && value.length < 600) idsIn(value).forEach((t) => ids.add(t));
        }
      }
    }
    if (all.length <= 1) idsIn(location.pathname + location.search).forEach((t) => ids.add(t));

    for (const m of document.querySelectorAll('meta[property^="og:video"], meta[name="twitter:player:stream"]')) {
      if (MEDIA_URL.test(m.content)) add(m.content, 'page');
    }
    for (const e of performance.getEntriesByType('resource')) {
      if (MEDIA_URL.test(e.name)) add(e.name, 'network');
    }
    // Many sites ship the file URLs in inline JSON.
    let budget = 6e6;
    for (const s of document.scripts) {
      if (s.src || budget <= 0) continue;
      const text = s.textContent;
      budget -= text.length;
      for (const url of urlsIn(text)) add(url, 'page');
      if (candidates.size > 150) break;
    }

    return {
      candidates: [...candidates.values()].slice(0, 150),
      ids: [...ids].slice(0, 80),
      duration: Number.isFinite(video.duration) ? video.duration : null,
      live: video.duration === Infinity,
      drm: !!video.mediaKeys,
      width: video.videoWidth,
      height: video.videoHeight,
      alone: all.length <= 1,
      title: document.title,
      referrerPolicy: document.querySelector('meta[name="referrer" i]')?.content.trim().toLowerCase() ?? '',
    };
  }

  function urlsIn(text) {
    const found = text.match(/https?:(?:\\?\/|\\u002[fF]){2}[^"'\s<>]{4,3000}/g) ?? [];
    return found
      .map((u) =>
        u
          .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
          .replace(/\\\//g, '/')
          .replace(/&amp;/g, '&')
          .replace(/\\.*$/, ''),
      )
      .filter((u) => MEDIA_URL.test(u));
  }

  // ---------- the bar ----------

  function mount() {
    if (host?.isConnected) return;
    host ??= document.createElement('framehound-overlay');
    if (!layer) {
      layer = host.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = CSS;
      layer.append(style);
    }
    host.style.cssText = 'all:initial!important;position:absolute!important;left:0!important;top:0!important;width:0!important;height:0!important;z-index:2147483647!important';
    document.documentElement.append(host);
  }

  const icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

  const face = (name, text) => `<span class="glyph">${icon(name)}</span><span class="text">${text}</span>`;

  function createBar(video) {
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.hidden = true;
    bar.innerHTML =
      '<div class="pill">' +
      `<button class="icon dl" title="Videoyu indir" aria-label="Videoyu indir">${face('download', 'İndir')}</button>` +
      `<button class="icon scan" title="Videoyu tara" aria-label="Videoyu tara">${icon('scan')}</button></div>` +
      '<div class="pop msg" role="status" hidden></div><div class="pop menu" role="menu" aria-label="İndirme seçenekleri" hidden></div>';
    // Clicks must not reach the player underneath (play/pause, navigation).
    for (const type of ['click', 'dblclick', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend']) {
      bar.addEventListener(type, (e) => e.stopPropagation());
    }
    const item = { video, bar, job: null, session: null, noteTimer: null, spot: null };
    const dl = bar.querySelector('.dl');
    dl.setAttribute('aria-haspopup', 'menu');
    dl.addEventListener('click', (e) => {
      bar.classList.toggle('keyboard', e.detail === 0); // no animation for key presses
      if (item.job) cancel(item);
      else if (item.session) closeMenu(item);
      else openMenu(item);
    });
    bar.querySelector('.scan').hidden = !SHOW_SCAN;
    bar.addEventListener('keydown', (e) => {
      if (!item.session) return;
      e.stopPropagation(); // the page's player has its own shortcuts
      const rows = [...bar.querySelectorAll('.row')];
      const at = rows.indexOf(layer.activeElement);
      if (e.key === 'Escape') {
        closeMenu(item);
        dl.focus();
      } else if (e.key === 'ArrowDown') rows[(at + 1) % rows.length]?.focus();
      else if (e.key === 'ArrowUp') rows.at(at <= 0 ? -1 : at - 1)?.focus();
      else return;
      e.preventDefault();
    });
    bar.querySelector('.scan').addEventListener('click', () => {
      send({ type: 'fh:scanVideo', src: video.currentSrc || video.src || null }).catch((err) => note(item, err.message));
    });
    layer.append(bar);
    return item;
  }

  function note(item, text, ms = 6000) {
    const el = item.bar.querySelector('.msg');
    clearTimeout(item.noteTimer);
    el.textContent = text ?? '';
    el.hidden = !text;
    item.bar.classList.toggle('open', !!text);
    if (text && ms) {
      item.noteTimer = setTimeout(() => {
        note(item, null);
        place();
      }, ms);
    }
  }

  function setBusy(item, job, percent) {
    item.job = job;
    item.bar.classList.toggle('busy', !!job);
    const dl = item.bar.querySelector('.dl');
    const label = !job ? 'Videoyu indir' : `İndirmeyi iptal et${percent == null ? '' : ` (${percent}%)`}`;
    dl.title = label;
    dl.setAttribute('aria-label', label);
    if (!job) {
      dl.innerHTML = face('download', 'İndir');
      return;
    }
    if (!dl.querySelector('.ring')) {
      dl.innerHTML = face('stop', '');
      dl.querySelector('.glyph').insertAdjacentHTML(
        'afterbegin',
        '<svg class="ring" viewBox="0 0 36 36"><circle cx="18" cy="18" r="16"/><circle class="value" cx="18" cy="18" r="16" pathLength="100"/></svg>',
      );
    }
    dl.querySelector('.ring').classList.toggle('wait', percent == null);
    dl.querySelector('.text').textContent = percent == null ? '' : `${percent}%`;
    dl.querySelector('.value').style.strokeDashoffset = 100 - (percent ?? 25);
  }

  /** Plain success needs no words, just a check mark for a moment. */
  function flashDone(item) {
    const dl = item.bar.querySelector('.dl');
    dl.innerHTML = face('done', 'İndi');
    dl.title = 'İndirildi';
    item.flash = true;
    setTimeout(() => {
      item.flash = false;
      if (!item.job) setBusy(item, null);
      place();
    }, 2200);
  }

  async function send(msg) {
    if (!chrome.runtime?.id) {
      stop();
      throw new Error('Eklenti güncellendi, sayfayı yenile.');
    }
    const res = await chrome.runtime.sendMessage(msg);
    if (res?.error) throw new Error(res.error);
    return res;
  }

  // ---------- the menu ----------

  function openMenu(item, extra = {}) {
    for (const other of items.values()) closeMenu(other);
    note(item, null);
    item.bar.classList.add('open');
    const session = newId();
    item.session = session;
    jobs.set(session, item);
    const menu = item.bar.querySelector('.menu');
    menu.classList.remove('wide');
    menu.innerHTML = '<div class="bone" style="width:45%"></div><div class="bone" style="width:60%"></div><div class="bone" style="width:50%"></div>';
    menu.setAttribute('aria-busy', 'true');
    menu.hidden = false;
    item.bar.classList.add('open');
    place();
    listChoices(item, session, extra).catch((err) => finish(session, err.message));
  }

  function closeMenu(item) {
    if (!item.session) return;
    if (jobs.delete(item.session)) send({ type: 'fh:downloadCancel', job: item.session }).catch(() => {}); // still loading
    item.session = null;
    item.bar.querySelector('.menu').hidden = true;
    item.bar.classList.remove('open');
  }

  async function listChoices(item, session, extra) {
    const { video } = item;
    if (YOUTUBE) {
      item.youtube = youtubeId(video);
      if (!item.youtube) throw new Error('Video adresini bulamadım, videonun kendi sayfasını aç.');
      await send({ type: 'fh:ytdlp', job: session, id: item.youtube, action: 'list' });
      return;
    }
    const src = video.currentSrc || video.src;
    if (/^(blob|data):/.test(src) && !extra.pick) {
      // A blob made from a File/Blob is the whole video. One backed by
      // MediaSource (streaming) can't be fetched and goes on to matching.
      const blob = await fetch(src).then((r) => r.blob()).catch(() => null);
      if (blob?.size) {
        const save = () => {
          saveInPage(src, blob.type);
          flashDone(item);
        };
        showMenu(session, { items: [{ label: 'Orijinal', size: blob.size, run: save }] });
        return;
      }
    }
    await send({ type: 'fh:download', action: 'list', job: session, ...extra, video: describe(video) });
  }

  const sizeText = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

  function row(label, { size, tag, symbol, onClick }) {
    const b = document.createElement('button');
    b.className = 'row';
    b.setAttribute('role', 'menuitem');
    if (symbol) b.innerHTML = icon(symbol);
    const add = (cls, text) => {
      const el = document.createElement('span');
      el.className = cls;
      el.textContent = text;
      b.append(el);
    };
    add('name', label);
    if (tag) add('tag', tag);
    if (size) add('size', sizeText(size));
    b.addEventListener('click', onClick);
    return b;
  }

  /** Takes the loading menu's place; null if it was closed in the meantime. */
  function fillMenu(session) {
    const item = jobs.get(session);
    if (!item || item.session !== session) return null;
    jobs.delete(session);
    const menu = item.bar.querySelector('.menu');
    menu.removeAttribute('aria-busy');
    menu.replaceChildren();
    return { item, menu };
  }

  function showMenu(session, { items: choices, audio }) {
    const open = fillMenu(session);
    if (!open) return;
    const { item, menu } = open;
    const start = (choice) => () => {
      closeMenu(item);
      if (choice.run) choice.run();
      else download(item, session, choice.id);
    };
    const rows = document.createElement('div');
    rows.className = 'rows';
    choices.forEach((c) => {
      const quality = parseInt(c.label, 10);
      const tag = quality >= 4320 ? '8K' : quality >= 2160 ? '4K' : null;
      rows.append(row(c.label, { size: c.size, tag, onClick: start(c) }));
    });
    menu.append(rows);
    if (audio) {
      const line = document.createElement('div');
      line.className = 'line';
      menu.append(line, row('Yalnızca ses', { size: audio.size, symbol: 'sound', onClick: start({ id: 'audio' }) }));
    }
    focusFirst(item, menu);
  }

  function showCandidates(session, options) {
    const open = fillMenu(session);
    if (!open) return;
    const { item, menu } = open;
    menu.classList.add('wide');
    const head = document.createElement('div');
    head.className = 'head';
    head.textContent = 'Hangisi bu video?';
    menu.append(head);
    for (const o of options) {
      const b = row(o.label, {
        onClick: () => {
          closeMenu(item);
          openMenu(item, { pick: o.url, from: session });
        },
      });
      b.title = o.url;
      menu.append(b);
    }
    focusFirst(item, menu);
  }

  /** Only for keyboard users; a mouse click shouldn't leave a row lit up. */
  function focusFirst(item, menu) {
    if (item.bar.querySelector('.dl:focus-visible')) menu.querySelector('.row')?.focus();
  }

  async function download(item, session, choice) {
    note(item, null);
    const job = newId();
    jobs.set(job, item);
    setBusy(item, job, null);
    try {
      if (YOUTUBE) await send({ type: 'fh:ytdlp', job, id: item.youtube, action: 'get', choice });
      else await send({ type: 'fh:download', action: 'get', job, session, choice });
    } catch (err) {
      finish(job, err.message);
    }
  }

  /** The id of the video being shown: from the address, or in lists and
   *  hover previews from the link around the player. */
  function youtubeId(video) {
    const from = (url) => /(?:[?&]v=|\/(?:shorts|embed|live)\/)([\w-]{11})(?![\w-])/.exec(url ?? '')?.[1];
    const own = from(location.href);
    if (own) return own;
    for (const el of chain(video, 14)) {
      const id = from(el.getAttribute('href')) ?? from(el.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]')?.href);
      if (id) return id;
    }
    return null;
  }

  function saveInPage(url, type) {
    const a = document.createElement('a');
    a.href = url;
    a.download = `${document.title.replace(/[\\/:*?"<>|\s]+/g, ' ').trim().slice(0, 100) || 'video'}.${/webm/.test(type) ? 'webm' : 'mp4'}`;
    a.click();
  }

  function cancel(item) {
    send({ type: 'fh:downloadCancel', job: item.job }).catch(() => {});
    finish(item.job, 'İptal edildi.');
  }

  function finish(job, text) {
    const item = jobs.get(job);
    if (!item) return;
    jobs.delete(job);
    if (item.session === job) closeMenu(item);
    else setBusy(item, null);
    if (text === 'İndirildi.' || text === 'İndirme başladı.') flashDone(item);
    else note(item, text);
    place();
  }

  /** A click anywhere else, in the page or its player, closes the menu or message. */
  function onOutside(e) {
    if (e.target === host) return;
    let closed = false;
    for (const item of items.values()) {
      if (!item.session && item.bar.querySelector('.msg').hidden) continue;
      closeMenu(item);
      note(item, null);
      closed = true;
    }
    if (closed) place();
    if (e.pointerType !== 'mouse') onPoint(e); // no hovering on touch: a tap does it
  }

  // ---------- which video ----------

  // Pages can hold dozens of videos, many of them decoration. Only the one
  // under the pointer gets a button, plus any with an open menu or a download.
  let current = null;
  let next; // where the pointer went; becomes current after a short delay
  let nextTimer = 0;
  let point = null;
  let looking = 0;
  let onBar = false;

  const inUse = (item) =>
    item.video === current || item.session || item.job || item.flash || !item.bar.querySelector('.msg').hidden || item.bar.querySelector(':focus-visible');

  function onPoint(e) {
    point = { x: e.clientX, y: e.clientY };
    if (items.size) looking ||= setTimeout(look, 50);
  }

  function onLeave(e) {
    if (e.relatedTarget || e.pointerType !== 'mouse') return;
    point = null; // left the window, or went into a frame
    if (items.size) looking ||= setTimeout(look, 50);
  }

  function look() {
    clearTimeout(looking);
    looking = 0;
    if (!enabled || scrolling) return;
    const hit = point && document.elementFromPoint(point.x, point.y);
    onBar = !!hit && hit === host;
    const found = onBar ? { video: current } : (hit && videoAt(hit, point)) || { video: null };
    if (found.video === current) {
      clearTimeout(nextTimer);
      next = undefined;
      return;
    }
    if (found.video === next) return; // already on its way
    next = found.video;
    clearTimeout(nextTimer);
    // Time to reach the button, and to pass over a neighbour on the way there.
    const wait = !next || found.behind ? 350 : current ? 160 : 0;
    nextTimer = setTimeout(() => {
      current = next;
      next = undefined;
      const item = items.get(current);
      if (item) item.behind = found.behind;
      place();
    }, wait);
  }

  /** The video at a point. `behind` means it lies under some other layer of
   *  the page, like a background, where the pointer has to rest a little. */
  function videoAt(hit, { x, y }) {
    const under = [];
    for (const video of items.keys()) {
      const r = video.getBoundingClientRect();
      if (r.width < MIN_W || r.height < MIN_H || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      under.push({ video, r, area: r.width * r.height, off: Math.hypot(x - (r.left + r.right) / 2, y - (r.top + r.bottom) / 2) });
    }
    if (!under.length) return null;
    // Tilted videos overlap with their boxes: trust the browser, then the nearest.
    const stack = document.elementsFromPoint(x, y);
    under.sort((a, b) => stack.includes(b.video) - stack.includes(a.video) || a.off - b.off);
    const direct = under.find((u) => u.video === hit) ?? under.filter((u) => coveredBy(hit, u.video, u.area)).sort((a, b) => a.area - b.area)[0];
    if (direct) return { video: direct.video, behind: false };
    // Text, controls, headers and dialogs in front are what the user is after.
    if (hit.closest('a[href], button, input, textarea, select, label, [role="button"], [contenteditable]')) return null;
    if ([...hit.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim())) return null;
    if (/^(img|canvas|svg|iframe)$/i.test(hit.localName)) return null;
    const [{ video }] = under;
    const above = new Set(chain(video));
    if (chain(hit).some((el) => !above.has(el) && getComputedStyle(el).position === 'fixed')) return null;
    return { video, behind: true };
  }

  // ---------- placement ----------

  const GAP = 5;
  const EDGE = 4; // distance kept from the window's edge

  /** The topmost page element at a point, looking through our own bar. */
  function hitAt(x, y) {
    const el = document.elementFromPoint(x, y);
    return el === host ? document.elementsFromPoint(x, y).find((e) => e !== host) : el;
  }

  /** Player controls sit on top of the video but share a similar-sized box. */
  function coveredBy(hit, video, area) {
    const above = new Set(chain(video));
    const common = chain(hit).find((el) => above.has(el));
    if (!common || common === document.body || common === document.documentElement) return false;
    const r = common.getBoundingClientRect();
    return r.width * r.height <= area * 2.5;
  }

  /** Is this point of the video really on screen, not under a modal or header? */
  function showsAt(video, rect, x, y) {
    const hit = hitAt(x, y);
    return !!hit && (hit === video || hit.contains(video) || coveredBy(hit, video, rect.width * rect.height));
  }

  function onScreen(video, r, view) {
    const left = Math.max(r.left, 0);
    const right = Math.min(r.right, view.w);
    const top = Math.max(r.top, 0);
    const bottom = Math.min(r.bottom, view.h);
    return showsAt(video, r, (left + right) / 2, (top + bottom) / 2) || showsAt(video, r, right - 20, top + 20);
  }

  /** Places around the video, best first. Side spots slide along the edge, so
   *  they stay reachable while a tall video is partly scrolled out. */
  const SPOTS = {
    right: (r) => ({ x: r.right + GAP, y: slide(r), vertical: true }),
    left: (r) => ({ x: r.left - GAP - THICK, y: slide(r), vertical: true }),
    top: (r) => ({ x: r.right - WIDE, y: r.top - GAP - THICK }),
    topLeft: (r) => ({ x: r.left, y: r.top - GAP - THICK }),
    bottom: (r) => ({ x: r.right - WIDE, y: r.bottom + GAP }),
    bottomLeft: (r) => ({ x: r.left, y: r.bottom + GAP }),
  };
  const slide = (r) => Math.min(Math.max(r.top, EDGE), r.bottom - TALL);

  function boxOf(name, r) {
    const s = SPOTS[name](r);
    return { name, ...s, w: s.vertical ? THICK : WIDE, h: s.vertical ? TALL : THICK };
  }

  const fits = (b, view) => b.x >= EDGE && b.y >= EDGE && b.x + b.w <= view.w - EDGE && b.y + b.h <= view.h - EDGE;
  /** Room between two bars, so it stays clear which video each belongs to. */
  const crowded = (a, b) => overlap({ x: a.x - 24, y: a.y - 4, w: a.w + 48, h: a.h + 8 }, b);
  // crypto.randomUUID doesn't exist on plain http pages.
  const newId = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join('-');
  const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  /** Would the bar cover text, a control or another picture here? */
  function isFree(b) {
    const checked = new Set();
    for (const [fx, fy] of [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]]) {
      const el = hitAt(b.x + b.w * fx, b.y + b.h * fy);
      if (!el || checked.has(el)) continue;
      checked.add(el);
      if (/^(video|img|canvas|iframe|svg|path|button|input|textarea|select)$/i.test(el.localName)) return false;
      const control = el.closest('button, a[href], [role="button"], [role="link"]');
      if (control && control.getBoundingClientRect().height < 120) return false;
      let budget = 12; // long articles have many text nodes
      for (let node = el.firstChild; node && budget; node = node.nextSibling, budget--) {
        if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const t of range.getClientRects()) if (overlap(b, { x: t.x, y: t.y, w: t.width, h: t.height })) return false;
      }
    }
    return true;
  }

  /** Is the page dark where the bar goes? Over a video nobody knows, and white
   *  stands out best there. */
  function onDark(b) {
    if (b.name === 'inside') return true;
    for (const el of chain(hitAt(b.x + b.w / 2, b.y + b.h / 2))) {
      const [red, green, blue, alpha = 1] = (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) ?? []).map(Number);
      if (/^rgb/.test(getComputedStyle(el).backgroundColor) && alpha > 0.5) return red * 0.3 + green * 0.59 + blue * 0.11 < 128;
    }
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    return /dark/.test(scheme) && (!/light/.test(scheme) || matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function chooseSpot(item, r, view, taken) {
    const names = Object.keys(SPOTS);
    // Try the current side first, so the bar doesn't jump around.
    if (SPOTS[item.spot]) names.unshift(...names.splice(names.indexOf(item.spot), 1));
    for (const name of names) {
      const b = boxOf(name, r);
      if (fits(b, view) && !taken.some((t) => crowded(b, t)) && isFree(b)) return b;
    }
    // No clear space (full-bleed player, iframe, dense grid): inside the corner.
    return { name: 'inside', x: Math.min(r.right, view.w) - WIDE - 8, y: Math.max(r.top, 0) + 8, w: WIDE, h: THICK };
  }

  /** Measures first and writes afterwards, so it causes at most one layout. */
  function place() {
    if (!enabled || !items.size) return;
    const view = { w: document.documentElement.clientWidth || innerWidth, h: innerHeight };
    const origin = host.getBoundingClientRect(); // moves with the document
    const suppressed = Date.now() < hiddenUntil || !!document.fullscreenElement;
    const taken = [];
    const plan = [];
    for (const [video, item] of items) {
      if (!inUse(item)) {
        plan.push([item, null]);
        continue;
      }
      const r = video.getBoundingClientRect();
      const show =
        !suppressed &&
        r.width >= MIN_W && r.height >= MIN_H &&
        r.bottom > 50 && r.right > 80 && r.top < view.h - 40 && r.left < view.w - 80 &&
        (video.checkVisibility?.({ visibilityProperty: true }) ?? true) &&
        (video === current || item.behind || onScreen(video, r, view));
      const box = show ? chooseSpot(item, r, view, taken) : null;
      if (box) taken.push(box);
      item.rect = r;
      if (box) box.dark = onDark(box);
      plan.push([item, box]);
    }
    for (const [item, box] of plan) {
      item.bar.hidden = !box;
      if (!box) continue;
      item.spot = box.name;
      item.bar.classList.toggle('vertical', !!box.vertical);
      item.bar.classList.toggle('light', box.dark);
      item.bar.style.translate = `${Math.round(box.x - origin.x)}px ${Math.round(box.y - origin.y)}px`;
      const below = box.y + box.h + 290 < view.h || box.y < view.h / 2;
      const start = box.x + 250 < view.w;
      for (const pop of item.bar.querySelectorAll('.pop')) {
        pop.classList.toggle('below', below);
        pop.classList.toggle('above', !below);
        pop.classList.toggle('start', start);
        pop.classList.toggle('end', !start);
      }
    }
  }

  let placing = 0;
  function placeSoon(ms = 0) {
    clearTimeout(placing);
    placing = setTimeout(() => requestAnimationFrame(place), ms);
  }

  /** Scrolling the document needs no work at all: the bars move with it.
   *  Only when something inside the page scrolls do bars step aside. */
  function onScroll(e) {
    if (!items.size) return;
    if (e.target !== document && !scrolling && [...items.keys()].some((v) => e.target.contains?.(v))) {
      scrolling = true;
      for (const item of items.values()) item.bar.hidden = true;
    }
    clearTimeout(settle);
    settle = setTimeout(() => {
      scrolling = false;
      requestAnimationFrame(place);
      look(); // another video may be under the pointer now
    }, 120);
  }
  let scrolling = false;
  let settle = 0;

  // Layouts also move without any event (carousels, late content). A cheap
  // comparison for the video in use; it waits while the pointer is on the bar.
  let ticks = 0;
  function tick() {
    if (document.hidden || scrolling) return;
    if (!chrome.runtime?.id) return stop(); // extension was reloaded
    let moved = ++ticks % 16 === 0; // now and then also check what covers it
    for (const [video, item] of items) {
      if (!video.isConnected) {
        drop(video);
        continue;
      }
      if (!inUse(item) || onBar) continue;
      const r = video.getBoundingClientRect();
      const o = item.rect;
      if (!o || Math.abs(r.x - o.x) + Math.abs(r.y - o.y) + Math.abs(r.width - o.width) + Math.abs(r.height - o.height) > 2) moved = true;
    }
    if (moved && !onBar) place();
  }

  function show(video) {
    if (items.has(video)) return placeSoon(); // came back during a download
    mount();
    items.set(video, createBar(video));
    sizes.observe(video);
    timer ??= setInterval(tick, 250);
    if (point) looking ||= setTimeout(look, 50);
  }

  /** Off screen: forget it, unless its menu or download is still in use. */
  function drop(video) {
    const item = items.get(video);
    if (!item) return;
    if (item.job && video.isConnected) {
      item.bar.hidden = true;
      return;
    }
    if (video === current) current = null;
    closeMenu(item);
    item.bar.remove();
    items.delete(video);
    sizes.unobserve(video);
    if (!video.isConnected) seen.unobserve(video);
    if (!items.size) {
      clearInterval(timer);
      timer = null;
    }
  }

  const onEvent = [
    ['scroll', onScroll],
    ['resize', () => placeSoon(120)],
    ['fullscreenchange', () => placeSoon()],
    ['pointerdown', onOutside],
    ['pointermove', onPoint],
    ['pointerout', onLeave],
  ];

  function start() {
    if (enabled) return;
    enabled = true;
    seen = new IntersectionObserver((entries) => {
      for (const e of entries) e.isIntersecting ? show(e.target) : drop(e.target);
    });
    sizes = new ResizeObserver(() => placeSoon(60));
    watch.onAdd = (video) => seen.observe(video);
    watch.videos.forEach(watch.onAdd);
    for (const [type, fn] of onEvent) addEventListener(type, fn, { capture: true, passive: true });
  }

  function stop() {
    if (!enabled) return;
    enabled = false;
    watch.onAdd = () => {};
    seen.disconnect();
    sizes.disconnect();
    clearInterval(timer);
    timer = null;
    for (const [type, fn] of onEvent) removeEventListener(type, fn, { capture: true });
    clearTimeout(nextTimer);
    current = null;
    next = undefined;
    items.clear();
    host?.remove();
    host = layer = null;
  }

  // ---------- wiring ----------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'fh:overlayHide') {
      // Keep the buttons out of screenshots.
      hiddenUntil = Date.now() + 1500;
      place();
      requestAnimationFrame(() => requestAnimationFrame(() => sendResponse(true)));
      return true;
    }
    if (msg?.type !== 'fh:downloadStatus') return false;
    const item = jobs.get(msg.job);
    if (!item) return false;
    if (msg.menu) showMenu(msg.job, msg.menu);
    else if (msg.choose) showCandidates(msg.job, msg.choose);
    else if (msg.done || msg.error) finish(msg.job, msg.error || msg.done);
    else if (item.job === msg.job) setBusy(item, msg.job, msg.percent);
    return false;
  });

  const apply = (settings) => (settings?.overlay === false ? stop() : start());
  chrome.storage.sync.get('settings').then(({ settings }) => apply(settings));
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync' && changes.settings) apply(changes.settings.newValue);
  });

  window.__fhOverlay = true;
})();
