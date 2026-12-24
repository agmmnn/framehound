// Crop + mirror a frame, then search the result.
// Source: ?img=<id> or ?scan=<id>&i=<n>.
import { icon, fillIcons } from './icons.js';
import { imageFromParams, saveImage, formatTime } from './store.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

const MIN_SELECTION = 12; // px in source coordinates
const MAX_SEARCH_SIDE = 4096; // full-page shots are shrunk before uploading
const MIN_OUTPUT_SIDE = 240; // small crops are upscaled so engines accept them

const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const stage = $('stage');
const selEl = $('selection');

const state = {
  source: null, // HTMLImageElement
  info: null, // { time, title, ... }
  mirrored: false,
  sel: null, // { x, y, w, h } in canvas (= source) pixels, already in mirrored space
};

function draw() {
  const img = state.source;
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  ctx.save();
  if (state.mirrored) {
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(img, 0, 0);
  ctx.restore();
  updateSelection();
}

/** Canvas pixels per CSS pixel of the displayed canvas. */
function scale() {
  return canvas.width / canvas.getBoundingClientRect().width;
}

function updateSelection() {
  const s = state.sel;
  $('clear').disabled = !s;
  if (!s) {
    selEl.hidden = true;
  } else {
    const k = scale();
    selEl.hidden = false;
    Object.assign(selEl.style, {
      left: `${s.x / k}px`,
      top: `${s.y / k}px`,
      width: `${s.w / k}px`,
      height: `${s.h / k}px`,
    });
    $('selSize').textContent = `${Math.round(s.w)}×${Math.round(s.h)}`;
  }
  const out = outputSize(MAX_SEARCH_SIDE);
  $('outInfo').textContent =
    `${out.w} × ${out.h}${state.mirrored ? ' · aynalı' : ''}${s ? ' · kırpılmış' : ''}`;
}

function outputSize(maxSide = Infinity) {
  const w = state.sel?.w ?? canvas.width;
  const h = state.sel?.h ?? canvas.height;
  const k = Math.min(Math.max(1, MIN_OUTPUT_SIDE / Math.min(w, h)), maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

function renderCanvas(maxSide) {
  const s = state.sel ?? { x: 0, y: 0, w: canvas.width, h: canvas.height };
  const { w, h } = outputSize(maxSide);
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const octx = out.getContext('2d');
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(canvas, s.x, s.y, s.w, s.h, 0, 0, w, h);
  return out;
}

function renderOutput(maxSide) {
  return renderCanvas(maxSide).toDataURL('image/jpeg', 0.92);
}

// ---------- selection by dragging ----------

let drag = null;

function pointFromEvent(e) {
  const r = canvas.getBoundingClientRect();
  const k = scale();
  return {
    x: Math.min(canvas.width, Math.max(0, (e.clientX - r.left) * k)),
    y: Math.min(canvas.height, Math.max(0, (e.clientY - r.top) * k)),
  };
}

stage.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !state.source) return;
  stage.setPointerCapture(e.pointerId);
  drag = { start: pointFromEvent(e), prev: state.sel };
});

stage.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = pointFromEvent(e);
  const { start } = drag;
  state.sel = {
    x: Math.min(start.x, p.x),
    y: Math.min(start.y, p.y),
    w: Math.abs(p.x - start.x),
    h: Math.abs(p.y - start.y),
  };
  updateSelection();
});

stage.addEventListener('pointerup', () => {
  if (!drag) return;
  // A click without a real drag clears the selection.
  if (!state.sel || state.sel.w < MIN_SELECTION || state.sel.h < MIN_SELECTION) state.sel = null;
  drag = null;
  updateSelection();
});

window.addEventListener('resize', updateSelection);

// ---------- tools ----------

function toggleMirror() {
  state.mirrored = !state.mirrored;
  $('mirror').setAttribute('aria-pressed', String(state.mirrored));
  if (state.sel) state.sel = { ...state.sel, x: canvas.width - state.sel.x - state.sel.w };
  draw();
}

$('mirror').addEventListener('click', toggleMirror);
$('clear').addEventListener('click', () => {
  state.sel = null;
  updateSelection();
});

window.addEventListener('keydown', (e) => {
  if (e.target?.closest?.('input, textarea')) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
    if (!state.source || String(getSelection())) return; // let selected text copy normally
    e.preventDefault();
    copyOutput();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape') {
    state.sel = null;
    updateSelection();
  } else if (e.key === 'm' || e.key === 'M') {
    toggleMirror();
  }
});

document.querySelectorAll('[data-engine]').forEach((btn) =>
  btn.addEventListener('click', async () => {
    const id = await saveImage({ dataUrl: renderOutput(MAX_SEARCH_SIDE), time: state.info?.time, title: state.info?.title });
    const self = await chrome.tabs.getCurrent();
    chrome.tabs.create({
      url: chrome.runtime.getURL(`src/search.html?img=${id}&e=${btn.dataset.engine}`),
      index: self.index + 1,
      openerTabId: self.id,
    });
  }),
);

let copyTimer;
async function copyOutput() {
  let ok = true;
  try {
    // The clipboard only takes PNG. Passing the promise keeps the user gesture alive.
    const png = new Promise((resolve, reject) =>
      renderCanvas().toBlob((b) => (b ? resolve(b) : reject(new Error('PNG oluşturulamadı'))), 'image/png'),
    );
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  } catch (err) {
    console.warn('[framehound] copy failed', err);
    ok = false;
  }
  const show = (symbol, label, cls) => {
    $('copy').innerHTML = icon(symbol);
    $('copy').ariaLabel = label;
    $('copy').className = `plain square ${cls}`;
  };
  if (ok) show('check', 'Kopyalandı', 'ok');
  else show('close', 'Kopyalanamadı', 'bad');
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => show('copy', 'Kopyala', ''), 1800);
}
$('copy').addEventListener('click', copyOutput);

$('download').addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = renderOutput();
  a.download = `framehound-${state.info?.time != null ? formatTime(state.info.time).replace(/:/g, '-') : Date.now()}${state.mirrored ? '-mirror' : ''}.jpg`;
  a.click();
});

// ---------- boot ----------

async function boot() {
  fillIcons();
  const info = await imageFromParams(params);
  if (!info) throw new Error('Görsel bulunamadı. Silinmiş olabilir.');
  state.info = info;
  const parts = [info.title, info.time != null ? formatTime(info.time) : null].filter(Boolean);
  $('title').textContent = parts.join(' · ') || 'Kırp ve ara';

  const img = new Image();
  img.src = info.dataUrl;
  await img.decode();
  state.source = img;
  // Full-page shots: show at readable width and let the page scroll.
  stage.classList.toggle('tall', img.naturalHeight > img.naturalWidth * 2.5);
  if (info.truncated) $('hint').textContent = 'Sayfa çok uzun olduğu için alt kısmı kesildi. ' + $('hint').textContent;
  if (params.get('mirror') === '1') toggleMirror();
  else draw();
}

boot().catch((err) => {
  $('error').hidden = false;
  $('error').textContent = err.message || String(err);
});
