// Offscreen document: works out which stream belongs to the clicked video,
// downloads it and hands a finished file to the service worker for saving.
import { UserError, parseHlsMaster, parseHlsMedia, parseDash } from './manifests.js';
import { isPrivateHost } from './hosts.js';
import { boxes, parseMoov, sidxDuration } from './mp4.js';

const MAX_INSPECT = 24; // candidates to look into per click
const CONFIDENT = 40;
const PARALLEL = 6;
const HEAD_BYTES = 256 * 1024;
const BLOB_CHUNK = 32 * 1024 * 1024;

const KEEP_SESSIONS = 12;

const jobs = new Map(); // job id -> AbortController
const temporary = new Map(); // blob URL -> removes its file on disk
const sessions = new Map(); // menu id -> { ranked, video, choices }

// Give the memory back once nothing has happened for a while.
let idleTimer = 0;
function closeWhenIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (jobs.size || temporary.size) closeWhenIdle();
    else chrome.runtime.sendMessage({ type: 'fh:offscreenIdle' }).catch(() => {});
  }, 5 * 60_000);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'fh:offscreen:start') {
    const abort = new AbortController();
    jobs.set(msg.job, abort);
    clearTimeout(idleTimer);
    run(msg, abort.signal).finally(() => {
      jobs.delete(msg.job);
      closeWhenIdle();
    });
    sendResponse({ ok: true });
  } else if (msg?.type === 'fh:offscreen:cancel') {
    jobs.get(msg.job)?.abort();
  } else if (msg?.type === 'fh:offscreen:release') {
    URL.revokeObjectURL(msg.url);
    temporary.get(msg.url)?.();
    temporary.delete(msg.url);
  }
  return false;
});

const tell = async (msg) => {
  const res = await chrome.runtime.sendMessage(msg);
  if (res?.error) throw new Error(res.error);
  return res;
};

// The network rules (Referer, cookies, local addresses) apply to every request
// made here, so work for different sites takes turns while work for the same
// site runs side by side.
const turn = { key: null, users: 0, video: null, hosts: new Set(), ready: null, over: null, end: null };

const active = new WeakMap(); // signal -> { page, hosts, pending }

/** Runs work(signal). Only requests made with that signal are let through, and
 *  all of them have stopped before the rules change for the next site. */
async function asPage(video, jobSignal, work) {
  const page = new URL(video.pageUrl);
  const key = `${page.origin} ${video.sandboxed}`;
  while (turn.key && turn.key !== key) await turn.over;
  if (!turn.key) {
    turn.key = key;
    turn.video = video;
    turn.hosts = new Set();
    turn.ready = null;
    turn.over = new Promise((r) => (turn.end = r));
  }
  turn.users++;
  // Hosts that may get cookies: the page's own site and those the tab was seen
  // loading media from.
  const hosts = video.sandboxed ? [] : [siteOf(page), ...video.observed.map((h) => new URL(`http://${h}`).hostname)];
  if (!turn.ready || hosts.some((h) => !turn.hosts.has(h))) {
    hosts.forEach((h) => turn.hosts.add(h));
    turn.ready = tell({ type: 'fh:setRules', pageUrl: turn.video.pageUrl, policy: turn.video.referrerPolicy, cookieHosts: [...turn.hosts] });
  }
  const own = new AbortController();
  const signal = AbortSignal.any([jobSignal, own.signal]);
  const pending = new Set();
  try {
    await turn.ready;
    active.set(signal, { page: new URL(turn.video.pageUrl), hosts: turn.hosts, pending });
    return await work(signal);
  } finally {
    active.delete(signal);
    own.abort();
    await Promise.allSettled(pending);
    if (!--turn.users) {
      turn.ready = null; // whoever joins during the reset sets the rules again
      await chrome.runtime.sendMessage({ type: 'fh:setRules' }).catch(() => {});
      if (!turn.users) {
        turn.key = null;
        turn.end();
      }
    }
  }
}

const siteOf = ({ hostname }) => hostname.replace(/^www\./, '');

async function run(msg, signal) {
  const { job, target } = msg;
  const status = (s) => chrome.runtime.sendMessage({ type: 'fh:jobStatus', job, target, ...s }).catch(() => {});
  try {
    if (msg.action === 'list') await listChoices(msg, signal, status);
    else await downloadChoice(msg, signal, status);
  } catch (err) {
    if (signal.aborted) return;
    console.warn('[framehound] download', err);
    status({ error: err instanceof UserError ? err.message : `İndirilemedi: ${err.message}` });
  }
}

/** Finds the stream and answers with the menu: qualities and audio. */
async function listChoices({ job, video, pick, from }, signal, status) {
  if (video.drm) throw new UserError('Bu video DRM korumalı, indirilemez.');
  if (video.live) throw new UserError('Canlı yayın indirilemez.');
  // After "which one is it?" the candidates have already been looked at.
  const ranked = sessions.get(from)?.ranked ?? (await asPage(video, signal, (s) => rank(video.candidates, video, s)));
  if (!ranked.length) throw new UserError('Bu videonun kaynağını bulamadım. Videoyu biraz oynatıp tekrar dene.');
  const best = (pick && ranked.find((m) => m.url === pick)) || ranked[0];
  if (best.live) throw new UserError('Canlı yayın indirilemez.');
  if (best.drm) throw new UserError('Bu video DRM korumalı, indirilemez.');

  const choices = choicesFor(best, ranked);
  sessions.set(job, { ranked, video, choices });
  if (sessions.size > KEEP_SESSIONS) sessions.delete(sessions.keys().next().value);

  if (!pick && best.score < CONFIDENT && !(video.alone && ranked.length === 1)) {
    return status({ choose: ranked.slice(0, 5).map((m) => ({ url: m.url, label: labelOf(m) })) });
  }
  status({
    menu: {
      items: choices.video.map((c, i) => ({ id: i, label: c.quality ? `${c.quality}p` : 'Orijinal', size: c.size || null })),
      audio: choices.audio ? { size: choices.audio.size || null } : null,
    },
  });
}

const shortSide = (o) => (o.width && o.height ? Math.min(o.width, o.height) : o.height || 0);

/** One entry per quality, best first. Each `get` returns the files to save. */
function choicesFor(m, ranked) {
  const estimate = (bandwidth) => (bandwidth && m.duration ? (bandwidth * m.duration) / 8 : 0);
  const unique = (list) => list.filter((c, i) => list.findIndex((o) => o.quality === c.quality) === i);

  if (m.kind === 'hls') {
    const load = async (v, signal) => (v.media ??= parseHlsMedia(await (await get(v.url, { signal })).text(), v.url));
    const loadAudio = async (v, signal) => {
      const audio = parseHlsMedia(await (await get(v.audioUrl, { signal })).text(), v.audioUrl);
      if (!audio.segments.length) throw new Error('ses listesi boş');
      return audio;
    };
    const lowest = m.variants.at(-1);
    return {
      video: unique(m.variants.map((v) => ({
        quality: shortSide(v),
        size: estimate(v.bandwidth),
        get: async (signal, progress) => {
          const media = await load(v, signal);
          const audio = v.audioUrl ? await loadAudio(v, signal) : null;
          const [a, b] = await fetchPair(media.segments, audio?.segments, signal, progress);
          return pack(a, b, signal, media.fmp4 ? 'mp4' : 'ts', audio?.fmp4 ? 'm4a' : 'aac');
        },
      }))),
      audio: {
        get: async (signal, progress) => {
          // Without a separate audio track, take it out of the smallest version.
          const list = m.variants[0].audioUrl ? await loadAudio(m.variants[0], signal) : await load(lowest, signal);
          return packAudio((await fetchPair(list.segments, null, signal, progress))[0], signal);
        },
      },
    };
  }

  if (m.kind === 'dash') {
    const { videos, audio } = m.dash;
    return {
      video: unique(videos.map((v) => ({
        quality: shortSide(v),
        size: estimate(v.bandwidth + (audio?.bandwidth ?? 0)),
        get: async (signal, progress) => {
          if (v.drm || audio?.drm) throw new UserError('Bu video DRM korumalı, indirilemez.');
          const [a, b] = await fetchPair(v.segments, audio?.segments, signal, progress);
          return pack(a, b, signal, v.ext, audio?.ext === 'webm' ? 'webm' : 'm4a');
        },
      }))),
      audio: audio && {
        size: estimate(audio.bandwidth),
        get: async (signal, progress) => {
          if (audio.drm) throw new UserError('Bu video DRM korumalı, indirilemez.');
          return packAudio((await fetchPair(audio.segments, null, signal, progress))[0], signal);
        },
      },
    };
  }

  // Plain files: other files of the same length and id are other qualities.
  const files = ranked
    .filter((o) => o.kind === 'file' && o.hasVideo && (o === m || sameVideo(o, m)))
    .sort((a, b) => shortSide(b) - shortSide(a) || (b === m) - (a === m) || b.size - a.size);
  const sound = ranked
    .filter((o) => o.kind === 'file' && !o.hasVideo && o.hasAudio && Math.abs(o.duration - m.duration) < 1)
    .sort((a, b) => b.size - a.size)[0];
  const withSound = files.filter((f) => f.hasAudio).at(-1);
  return {
    video: unique(files.map((f) => ({
      quality: shortSide(f),
      size: f.size + (f.hasAudio ? 0 : sound?.size ?? 0),
      get: async (signal, progress) => {
        const video = await readBlob(f.url, signal, (x) => progress(x * (f.hasAudio || !sound ? 1 : 0.85)));
        if (f.hasAudio) return [{ blob: video, ext: f.ext }];
        if (!sound) return [{ blob: video, ext: f.ext, silent: true }];
        return pack(video, await readBlob(sound.url, signal, (x) => progress(0.85 + x * 0.15)), signal, f.ext, 'm4a');
      },
    }))),
    audio: (sound || withSound) && {
      size: sound?.size,
      get: async (signal, progress) => packAudio(await readBlob((sound ?? withSound).url, signal, progress), signal),
    },
  };
}

/** Same length, and either both carry the video's id or they share one. */
function sameVideo(a, b) {
  if (!a.duration || Math.abs(a.duration - b.duration) > 0.15) return false;
  if (a.id && b.id) return true;
  const ids = (u) => (pathOf(u).match(/[A-Za-z0-9_-]{8,}/g) ?? []).filter((t) => /\d/.test(t));
  const other = new Set(ids(b.url));
  return ids(a.url).some((t) => other.has(t));
}

async function downloadChoice({ session, choice }, signal, status) {
  const s = sessions.get(session);
  const picked = choice === 'audio' ? s?.choices.audio : s?.choices.video[choice];
  if (!picked) throw new UserError('Liste eskimiş, menüyü yeniden aç.');
  const { video } = s;

  const files = await asPage(video, signal, (own) => picked.get(own, (f) => status({ percent: Math.floor(f * 100) })));
  signal.throwIfAborted();
  for (const f of files) {
    const url = URL.createObjectURL(f.blob);
    if (f.dispose) temporary.set(url, f.dispose);
    await tell({ type: 'fh:saveFile', url, filename: fileName(video, f.ext, picked.quality, f.suffix) });
  }
  status({ done: files.length > 1 ? 'İndirildi. Ses ayrı dosyada.' : files[0].silent ? 'İndirildi, ama ses bulunamadı.' : 'İndirildi.' });
}

// ---------- requests ----------

/** Checks a URL the page gave us and decides whether it may carry cookies.
 *  The network rules repeat both checks for redirects. */
function credentialsFor(url, { page, hosts }) {
  const { protocol, hostname } = new URL(url);
  if (!/^https?:$/.test(protocol)) throw new UserError('Desteklenmeyen video adresi.');
  if (hostname !== page.hostname && isPrivateHost(hostname)) throw new UserError('Video yerel ağdaki bir adresi gösteriyor, indirilmedi.');
  const site = siteOf(page);
  return hosts.has(hostname) || (hosts.has(site) && site.includes('.') && hostname.endsWith(`.${site}`)) ? 'include' : 'omit';
}

async function get(url, { range, signal, tries = 3 } = {}) {
  for (let attempt = 1; ; attempt++) {
    const turnOf = active.get(signal);
    if (!turnOf) throw new Error('istek durduruldu');
    const credentials = credentialsFor(url, turnOf);
    try {
      const request = fetch(url, {
        credentials,
        signal,
        headers: range ? { Range: `bytes=${range.start}-${range.end}` } : {},
      });
      turnOf.pending.add(request);
      const res = await request.finally(() => turnOf.pending.delete(request));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (err) {
      if (signal?.aborted || attempt >= tries) throw err;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
}

async function readBlob(url, signal, onProgress) {
  const res = await get(url, { signal });
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  let parts = [];
  let pending = 0;
  let done = 0;
  for (let r; !(r = await reader.read()).done; ) {
    parts.push(r.value);
    done += r.value.length;
    pending += r.value.length;
    if (pending > BLOB_CHUNK) {
      // Chrome can move blobs to disk, so long videos don't fill the memory.
      parts = [new Blob(parts)];
      pending = 0;
    }
    if (total) onProgress(Math.min(1, done / total));
  }
  return new Blob(parts, { type: 'video/mp4' });
}

const pathOf = (url) => new URL(url).pathname;

// ---------- matching ----------

async function rank(candidates, video, signal) {
  // Look at the most promising ones first; only so many get inspected.
  const hasId = (url) => video.ids.some((id) => url.includes(id));
  const weight = { direct: 100, element: 30, network: 10, page: 0 };
  const shortlist = candidates
    .map((c, i) => ({ ...c, order: i, id: hasId(c.url) }))
    .sort((a, b) => weight[b.from] + (b.id ? 50 : 0) - weight[a.from] - (a.id ? 50 : 0) || (b.at ?? 0) - (a.at ?? 0) || a.order - b.order)
    .slice(0, MAX_INSPECT);

  const look = (c) =>
    inspect(c.url, signal).then((m) => ({ ...c, ...m })).catch((err) => {
      if (signal.aborted) throw err;
      return null;
    });
  // Everything that points at this video first; the long tail only if needed.
  const first = shortlist.filter((c) => c.id || c.from === 'direct' || c.from === 'element');
  const rest = shortlist.filter((c) => !first.includes(c));
  const lasts = (m) => m && m.hasVideo && video.duration && Math.abs(m.duration - video.duration) < 0.6;
  let media = (await pool(first, 8, look)).filter(Boolean);
  const sure = media.some((m) => lasts(m) && (m.children || m.kind === 'dash' || m.hasAudio));
  if (!sure) media = media.concat((await pool(rest, 8, look)).filter(Boolean));

  // A master playlist already covers the variant playlists it lists.
  const covered = new Set(media.flatMap((m) => m.children ?? []));
  media = media.filter((m) => !covered.has(m.url));

  for (const m of media) {
    m.score = { direct: 100, element: 30, network: 5, page: 0 }[m.from];
    if (m.id) m.score += 40;
    if (video.duration && m.duration) {
      const off = Math.abs(m.duration - video.duration);
      m.score += off < Math.max(0.6, video.duration * 0.01) ? 45 : off < 2.5 ? 15 : -80;
    }
    if (m.children) m.score += 6;
    if (m.hasAudio) m.score += 4;
    if (m.height) m.score += Math.min(3, m.height / 720);
    if (m.kind === 'file' && !m.hasVideo) m.score -= 200; // audio only
  }
  return media.filter((m) => m.score > -100).sort((a, b) => b.score - a.score).concat(media.filter((m) => m.score <= -100));
}

async function inspect(url, signal) {
  const opts = { signal, tries: 1 };
  const res = await get(url, { ...opts, range: { start: 0, end: HEAD_BYTES - 1 } });
  const type = res.headers.get('content-type') ?? '';
  const finalUrl = res.url || url;

  const looksHls = /mpegurl/i.test(type) || /\.m3u8/i.test(url);
  const looksDash = /dash\+xml/i.test(type) || /\.mpd/i.test(url);
  if (looksHls || looksDash) {
    // Long manifests may have been cut by the range.
    let text = await res.text();
    if (res.status === 206) text = await (await get(url, opts)).text();
    if (looksDash) {
      const dash = parseDash(text, finalUrl);
      const v = dash.videos[0];
      if (!v) throw new Error('görüntü yok');
      return { kind: 'dash', dash, live: dash.live, drm: v.drm, duration: dash.duration, width: v.width, height: v.height, hasVideo: true, hasAudio: !!dash.audio };
    }
    const master = parseHlsMaster(text, finalUrl);
    if (!master) {
      const m = parseHlsMedia(text, finalUrl);
      return { kind: 'hls', variants: [{ url, media: m }], live: m.live, duration: m.duration, hasVideo: true };
    }
    const variant = master.variants[0];
    const m = parseHlsMedia(await (await get(variant.url, opts)).text(), variant.url);
    variant.media = m;
    return { kind: 'hls', variants: master.variants, children: master.children, live: m.live, duration: m.duration, width: variant.width, height: variant.height, hasVideo: true, hasAudio: true };
  }

  const size = Number(/\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1]) || Number(res.headers.get('content-length')) || 0;
  const head = await readHead(res, HEAD_BYTES);
  if (head[0] === 0x1a && head[1] === 0x45) return { kind: 'file', ext: 'webm', size, hasVideo: true, hasAudio: true };

  let bytes = head;
  let top = boxes(head);
  let moov = top.find((b) => b.type === 'moov');
  if (!moov || moov.partial) {
    // moov is large, or sits after the media data at the end of the file.
    const last = top.at(-1);
    const start = moov ? moov.start : last?.type === 'mdat' ? last.start + last.size : null;
    if (start == null || (size && start >= size)) throw new Error('MP4 değil');
    const end = Math.min(size || Infinity, start + (moov ? moov.size : 8e6)) - 1;
    const more = await get(url, { ...opts, range: { start, end } });
    if (more.status !== 206) throw new Error('aralık desteklenmiyor');
    bytes = new Uint8Array(await more.arrayBuffer());
    top = boxes(bytes);
    moov = top.find((b) => b.type === 'moov');
    if (!moov || moov.partial) throw new Error('MP4 değil');
  }
  const info = parseMoov(bytes, moov);
  const sidx = top.find((b) => b.type === 'sidx' && !b.partial);
  const duration = info.duration || (sidx ? sidxDuration(bytes, sidx) : 0);
  if (!duration && size && size < 50_000) throw new Error('sadece başlık parçası');
  const v = info.tracks.find((t) => t.kind === 'vide');
  return {
    kind: 'file',
    ext: 'mp4',
    size,
    duration,
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    drm: info.tracks.some((t) => t.encrypted),
    hasVideo: !!v,
    hasAudio: info.tracks.some((t) => t.kind === 'soun'),
  };
}

/** First bytes only: servers without range support send the whole file. */
async function readHead(res, limit) {
  const reader = res.body.getReader();
  const out = new Uint8Array(limit);
  let n = 0;
  for (let r; n < limit && !(r = await reader.read()).done; ) {
    const piece = r.value.subarray(0, limit - n);
    out.set(piece, n);
    n += piece.length;
  }
  reader.cancel().catch(() => {});
  return out.subarray(0, n);
}

function labelOf(m) {
  const t = m.duration ? `${Math.floor(m.duration / 60)}:${String(Math.floor(m.duration % 60)).padStart(2, '0')}` : null;
  const name = decodeURIComponent(pathOf(m.url).split('/').filter(Boolean).at(-1) ?? '').slice(0, 28);
  return [t, m.height ? `${shortSide(m)}p` : null, name].filter(Boolean).join(' · ');
}

// ---------- downloading ----------

/** One MP4 from the tracks, or the raw downloads if they can't be repackaged. */
async function pack(video, audio, signal, videoExt, audioExt) {
  try {
    const { toMp4 } = await import('./remux.js'); // large, only loaded when needed
    const { file, hasAudio, dispose } = await toMp4(video, audio, signal);
    return [{ blob: file, ext: 'mp4', silent: !hasAudio, dispose }];
  } catch (err) {
    if (signal.aborted) throw err;
    console.warn('[framehound] could not repackage, saving as is', err);
    return [{ blob: video, ext: videoExt }, ...(audio ? [{ blob: audio, ext: audioExt, suffix: ' (ses)' }] : [])];
  }
}

async function packAudio(blob, signal) {
  const { toMp4 } = await import('./remux.js');
  const { file, dispose } = await toMp4(null, blob, signal);
  return [{ blob: file, ext: 'm4a', dispose }];
}

async function fetchPair(video, audio, signal, onProgress) {
  const keys = new Map();
  const all = [...video, ...(audio ?? [])];
  let done = 0;
  // A single-file track has no segments to count, so follow its bytes instead.
  const single = video.length === 1 && !video[0].range && !video[0].key;
  const blobs = await pool(all, PARALLEL, async (seg, i) => {
    const blob = single && i === 0 ? await readBlob(seg.url, signal, (f) => onProgress(f * 0.95)) : await fetchSegment(seg, keys, signal);
    done++;
    if (!single) onProgress(done / all.length);
    return blob;
  });
  return [new Blob(blobs.slice(0, video.length)), audio ? new Blob(blobs.slice(video.length)) : null];
}

async function fetchSegment(seg, keys, signal) {
  const res = await get(seg.url, { range: seg.range, signal, tries: 4 });
  let data = await res.arrayBuffer();
  // Servers that ignore Range send the whole file.
  if (seg.range && res.status === 200) data = data.slice(seg.range.start, seg.range.end + 1);
  if (seg.key) {
    // Plain HLS transport encryption: the playlist itself points to the key.
    if (!keys.has(seg.key.url)) {
      keys.set(seg.key.url, get(seg.key.url, { signal }).then((r) => r.arrayBuffer())
        .then((raw) => crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt'])));
    }
    const iv = new Uint8Array(16);
    if (seg.key.iv) {
      const hex = seg.key.iv.replace(/^0x/i, '').padStart(32, '0');
      for (let i = 0; i < 16; i++) iv[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    } else new DataView(iv.buffer).setUint32(12, seg.sequence);
    data = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, await keys.get(seg.key.url), data);
  }
  return new Blob([data]); // blobs can move to disk, buffers can't
}

async function pool(list, size, work) {
  const out = new Array(list.length);
  let next = 0;
  let failed = false;
  await Promise.all(
    Array.from({ length: Math.min(size, list.length) }, async () => {
      while (next < list.length && !failed) {
        const i = next++;
        try {
          out[i] = await work(list[i], i);
        } catch (err) {
          failed = true;
          throw err;
        }
      }
    }),
  );
  return out;
}

function fileName(video, ext, height, suffix = '') {
  const title = (video.title || new URL(video.pageUrl).hostname)
    .replace(/[\\/:*?"<>|~\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .slice(0, 100)
    .replace(/[.\s]+$/, '');
  return `${title || 'video'}${height ? ` ${height}p` : ''}${suffix}.${ext}`;
}
