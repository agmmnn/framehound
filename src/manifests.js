// HLS (.m3u8) and DASH (.mpd) parsing: turns a manifest into lists of
// { url, range, key } segments for the best video and its audio.

export class UserError extends Error {}

// Manifests come from the page; this is far above any real video.
const MAX_SEGMENTS = 100_000;

const abs = (url, base) => new URL(url, base).href;

function attrs(line) {
  const out = {};
  for (const [, k, q, v] of line.matchAll(/([A-Z0-9-]+)=(?:"([^"]*)"|([^,]*))/g)) out[k] = q ?? v;
  return out;
}

/** Master playlist → variants (best first), or null for a media playlist. */
export function parseHlsMaster(text, base) {
  if (!/#EXT-X-STREAM-INF/.test(text)) return null;
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const audio = {};
  let variants = [];
  lines.forEach((line, i) => {
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = attrs(line);
      if (a.TYPE === 'AUDIO') (audio[a['GROUP-ID']] ??= []).push({ url: a.URI ? abs(a.URI, base) : null, main: a.DEFAULT === 'YES' });
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = attrs(line);
      const uri = lines.slice(i + 1).find((l) => l && !l.startsWith('#'));
      if (!uri) return;
      const [w, h] = (a.RESOLUTION ?? '0x0').split('x').map(Number);
      variants.push({ url: abs(uri, base), width: w, height: h, bandwidth: Number(a.BANDWIDTH) || 0, group: a.AUDIO, soundOnly: !w && /^(mp4a|ac-3|ec-3|opus|flac)[^,]*$/i.test(a.CODECS ?? '') });
    }
  });
  for (const v of variants) {
    const group = audio[v.group] ?? [];
    v.audioUrl = (group.find((x) => x.main) ?? group[0])?.url ?? null;
  }
  variants.sort((a, b) => b.width * b.height - a.width * a.height || b.bandwidth - a.bandwidth);
  const listed = variants.map((v) => v.url);
  if (variants.some((v) => !v.soundOnly)) variants = variants.filter((v) => !v.soundOnly);
  const children = [...listed, ...Object.values(audio).flat().map((x) => x.url)].filter(Boolean);
  return { variants, children };
}

export function parseHlsMedia(text, base) {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('HLS listesi değil');
  const segments = [];
  let duration = 0;
  let pending = 0;
  let sequence = 0;
  let key = null;
  let range = null;
  let map = null;
  let nextByte = 0;
  const parseRange = (s, from) => {
    const [len, at] = s.split('@').map(Number);
    const start = Number.isFinite(at) ? at : from;
    return { start, end: start + len - 1 };
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) pending = parseFloat(line.slice(8)) || 0;
    else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) sequence = Number(line.slice(22)) || 0;
    else if (line.startsWith('#EXT-X-BYTERANGE:')) range = parseRange(line.slice(17), nextByte);
    else if (line.startsWith('#EXT-X-KEY:')) {
      const a = attrs(line);
      if (a.METHOD === 'NONE') key = null;
      else if (a.METHOD === 'AES-128' && (!a.KEYFORMAT || a.KEYFORMAT === 'identity')) key = { url: abs(a.URI, base), iv: a.IV ?? null };
      else throw new UserError('Bu video DRM korumalı, indirilemez.');
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = attrs(line);
      const next = { url: abs(a.URI, base), range: a.BYTERANGE ? parseRange(a.BYTERANGE, 0) : null, key, sequence, init: true };
      if (next.url !== map?.url || next.range?.start !== map?.range?.start) segments.push(next);
      map = next;
    } else if (line && !line.startsWith('#')) {
      segments.push({ url: abs(line, base), range, key, sequence });
      nextByte = range ? range.end + 1 : 0;
      range = null;
      duration += pending;
      sequence++;
    }
  }
  return { segments, duration, live: !/#EXT-X-ENDLIST/.test(text) && !/PLAYLIST-TYPE:VOD/.test(text), fmp4: !!map };
}

function isoDuration(s) {
  const m = /^P(?:([\d.]+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?)?$/.exec(s ?? '');
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0;
}

export function parseDash(text, base) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const mpd = doc.documentElement;
  if (mpd.localName !== 'MPD') throw new Error('DASH listesi değil');
  const kids = (el, name) => [...el.children].filter((c) => c.localName === name);
  const rebase = (el, from) => {
    const b = kids(el, 'BaseURL')[0]?.textContent.trim();
    return b ? abs(b, from) : from;
  };
  const total = isoDuration(mpd.getAttribute('mediaPresentationDuration'));
  const periods = kids(mpd, 'Period');
  const lengthOf = (p, i) =>
    isoDuration(p.getAttribute('duration')) ||
    (isoDuration(periods[i + 1]?.getAttribute('start')) || total) - isoDuration(p.getAttribute('start'));
  // Several periods usually mean ads around the content: keep the longest.
  const period = periods.map((el, i) => ({ el, duration: lengthOf(el, i) })).sort((a, b) => b.duration - a.duration)[0];
  if (!period) throw new Error('DASH listesi boş');

  const reps = [];
  const periodBase = rebase(period.el, rebase(mpd, base));
  for (const set of kids(period.el, 'AdaptationSet')) {
    const setBase = rebase(set, periodBase);
    for (const rep of kids(set, 'Representation')) {
      const get = (n) => rep.getAttribute(n) ?? set.getAttribute(n);
      const mime = get('mimeType') ?? '';
      const kind = /^(video|audio)/.exec(mime || get('contentType') || '')?.[1];
      if (!kind) continue;
      const pick = (n) => kids(rep, n)[0] ?? kids(set, n)[0] ?? kids(period.el, n)[0];
      reps.push({
        kind,
        ext: /webm/.test(mime) ? 'webm' : 'mp4',
        codecs: get('codecs') ?? '',
        width: Number(get('width')) || 0,
        height: Number(get('height')) || 0,
        bandwidth: Number(get('bandwidth')) || 0,
        drm: kids(set, 'ContentProtection').length + kids(rep, 'ContentProtection').length > 0,
        segments: dashSegments(rep, set, rebase(rep, setBase), period.duration, pick, kids),
      });
    }
  }
  const best = (kind) =>
    reps
      .filter((r) => r.kind === kind && r.segments.length)
      .sort((a, b) => (b.ext === 'mp4') - (a.ext === 'mp4') || b.width * b.height - a.width * a.height || b.bandwidth - a.bandwidth);
  return { videos: best('video'), audio: best('audio')[0] ?? null, duration: period.duration, live: mpd.getAttribute('type') === 'dynamic' };
}

function dashSegments(rep, set, base, duration, pick, kids) {
  const byteRange = (s) => {
    if (!s) return null;
    const [start, end] = s.split('-').map(Number);
    return { start, end };
  };
  const template = pick('SegmentTemplate');
  if (template) {
    // Attributes may be split between the set's and the representation's template.
    const levels = [kids(rep, 'SegmentTemplate')[0], kids(set, 'SegmentTemplate')[0], template].filter(Boolean);
    const get = (n) => levels.find((l) => l.hasAttribute(n))?.getAttribute(n);
    const fill = (s, vars) =>
      abs(s.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (_, name, pad) => (name ? String(vars[name] ?? '').padStart(Math.min(Number(pad) || 0, 20), '0') : '$')), base);
    const vars = { RepresentationID: rep.getAttribute('id'), Bandwidth: rep.getAttribute('bandwidth') };
    const scale = Number(get('timescale')) || 1;
    let number = Number(get('startNumber') ?? 1);
    const media = get('media');
    const out = get('initialization') ? [{ url: fill(get('initialization'), vars), init: true }] : [];
    const add = (time) => {
      if (out.length >= MAX_SEGMENTS) throw new UserError('Bu videonun listesi bozuk ya da çok uzun.');
      out.push({ url: fill(media, { ...vars, Number: number++, Time: time }) });
    };
    const timeline = levels.map((l) => kids(l, 'SegmentTimeline')[0]).find(Boolean);
    if (timeline) {
      const rows = kids(timeline, 'S');
      const end = (Number(get('presentationTimeOffset')) || 0) + duration * scale;
      let t = 0;
      rows.forEach((s, i) => {
        const d = Number(s.getAttribute('d'));
        if (!(d > 0 && Number.isFinite(d))) throw new Error('geçersiz parça süresi');
        if (s.hasAttribute('t')) t = Number(s.getAttribute('t'));
        let repeat = Number(s.getAttribute('r')) || 0;
        if (repeat < 0) repeat = Math.ceil(((rows[i + 1] ? Number(rows[i + 1].getAttribute('t')) : end) - t) / d) - 1;
        for (let k = 0; k <= repeat; k++, t += d) add(t);
      });
    } else {
      const d = Number(get('duration'));
      if (!(d > 0)) return [];
      for (let k = Math.ceil((duration * scale) / d - 1e-6); k > 0; k--) add();
    }
    return out;
  }
  const list = pick('SegmentList');
  if (list) {
    const init = kids(list, 'Initialization')[0];
    const out = init ? [{ url: abs(init.getAttribute('sourceURL') ?? '', base), range: byteRange(init.getAttribute('range')), init: true }] : [];
    for (const s of kids(list, 'SegmentURL')) out.push({ url: abs(s.getAttribute('media') ?? '', base), range: byteRange(s.getAttribute('mediaRange')) });
    return out;
  }
  return [{ url: base }]; // the whole representation is one file
}
