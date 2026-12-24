import { fillIcons } from './icons.js';
import { getSettings, saveSettings, saveScan, loadScan, formatTime } from './store.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

const state = {
  scan: null, // { id, tabId, frameId, srcUrl, pageUrl, pageTitle, frames, ... }
  selected: new Set(),
  liveCount: 0,
  engine: 'yandex',
};

// ---------- scanning ----------

async function startScan() {
  const tabId = Number(params.get('tab'));
  const srcUrl = params.get('src') || null;
  const settings = await getSettings();
  const scanId = Date.now().toString(36);

  resetUi();
  showProgress(0, 1, 'Video aranıyor…');
  $('cancel').hidden = false;
  $('rescan').hidden = true;

  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new Error('Video sekmesi kapanmış.');
  $('source').textContent = tab.title || tab.url;

  // A video file opened directly in a tab (file://...mp4): read the file
  // itself and scan it here, which avoids the tainted-canvas screenshot path.
  if (tab.url?.startsWith('file://')) {
    if (!(await chrome.extension.isAllowedFileSchemeAccess())) {
      throw new Error(
        'Yerel dosyalara erişim kapalı. chrome://extensions → Framehound → Ayrıntılar → “Dosya URL’lerine erişime izin ver”i aç, ya da videoyu bu sayfaya sürükle.',
      );
    }
    const name = decodeURIComponent(new URL(tab.url).pathname.split('/').pop() || 'video');
    const blob = await fetch(tab.url).then((r) => r.blob()).catch(() => null);
    const file = blob && new File([blob], name, { type: blob.type });
    if (file && isVideoFile(file)) return startLocalScan(file);
  }

  await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['src/capture.js'] });

  let frameId = params.has('frame') ? Number(params.get('frame')) : null;
  if (frameId == null) {
    const probes = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: (s) => window.__framehound?.probe(s) ?? null,
      args: [srcUrl],
    });
    const best = probes
      .filter((p) => p.result)
      .sort((a, b) => (b.result.matched - a.result.matched) || (b.result.area - a.result.area))[0];
    if (!best) throw new Error('Bu sayfada video bulunamadı.');
    frameId = best.frameId;
  }

  state.scan = { id: scanId, tabId, frameId, srcUrl, pageUrl: tab.url, pageTitle: tab.title, frames: [] };
  state.liveCount = 0;

  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: (o) => window.__framehound.scan(o),
    args: [{ scanId, srcUrl, samples: settings.samples, maxFrames: settings.maxFrames, threshold: settings.threshold }],
  });
  if (!result) throw new Error('Tarama sonuç döndürmedi.');

  await finishScan(result);
  if (result.mode === 'screen') {
    showNote('Video CORS korumalı olduğu için kareler ekran görüntüsünden alındı. Oynatıcı kontrolleri veya altyazılar karelerde görünebilir.');
  }
}

function handleProgress(msg) {
  showProgress(msg.done, msg.total, `Taranıyor… ${state.liveCount + (msg.frame ? 1 : 0)} sahne bulundu`);
  if (msg.frame) {
    state.liveCount++;
    $('grid').append(cardFor(msg.frame, -1));
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'fh:progress' && msg.scanId === state.scan?.id) handleProgress(msg);
});

function finishScan(result) {
  Object.assign(state.scan, {
    frames: result.frames,
    duration: result.duration,
    mode: result.mode,
    sampled: result.sampled,
    createdAt: Date.now(),
  });
  render();
  $('progress').hidden = true;
  const kept = result.frames.length;
  $('progressText').textContent = `${kept} sahne${result.cancelled ? ' · durduruldu' : ''}`;
  return saveScan(state.scan).then(() => history.replaceState(null, '', `?scan=${state.scan.id}`));
}

// ---------- local files ----------

const localVideo = $('localVideo');
let localFile = null;

function showLocalPicker() {
  $('local').hidden = false;
}

function isVideoFile(file) {
  return file && (file.type.startsWith('video/') || /\.(mp4|m4v|webm|mov|mkv|ogv|avi)$/i.test(file.name));
}

async function startLocalScan(file) {
  if (state.scanning) return;
  if (!isVideoFile(file)) throw new Error(`"${file?.name ?? 'Dosya'}" bir video dosyası gibi görünmüyor.`);
  state.scanning = true;
  try {
    localFile = file;
    resetUi();
    showLocalPicker();
    $('dropzone').hidden = true;
    $('cancel').hidden = false;
    $('rescan').hidden = true;
    $('source').textContent = file.name;
    showProgress(0, 1, 'Video yükleniyor…');

    if (localVideo.src) URL.revokeObjectURL(localVideo.src);
    localVideo.hidden = false;
    localVideo.src = URL.createObjectURL(file);
    await new Promise((resolve, reject) => {
      localVideo.onloadedmetadata = resolve;
      localVideo.onerror = () =>
        reject(new Error('Tarayıcı bu videoyu oynatamıyor (codec desteklenmiyor olabilir, örn. bazı MKV/AVI/HEVC dosyaları).'));
    });

    const settings = await getSettings();
    const scanId = Date.now().toString(36);
    state.scan = { id: scanId, local: true, pageTitle: file.name, fileSize: file.size, frames: [] };
    state.liveCount = 0;

    const result = await window.__framehound.scan({
      scanId,
      srcUrl: localVideo.currentSrc,
      samples: settings.samples,
      maxFrames: settings.maxFrames,
      threshold: settings.threshold,
      onProgress: handleProgress,
    });
    await finishScan(result);
  } finally {
    state.scanning = false;
    $('cancel').hidden = true;
  }
}

$('filePicker').addEventListener('change', (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (file) startLocalScan(file).catch(showError);
});

$('openLocal').addEventListener('click', () => {
  if (!state.scanning) $('filePicker').click();
});

// Drag & drop anywhere on the page.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || state.scanning) return;
  dragDepth++;
  $('dropOverlay').hidden = false;
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('dropOverlay').hidden = true;
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('dropOverlay').hidden = true;
  const file = [...e.dataTransfer.files].find(isVideoFile) ?? e.dataTransfer.files[0];
  if (file) startLocalScan(file).catch(showError);
});

// ---------- rendering ----------

function resetUi() {
  $('grid').replaceChildren();
  $('error').hidden = true;
  $('note').hidden = true;
  $('engine').hidden = true;
  $('grid').classList.add('live');
  state.selected.clear();
  updateSelection();
}

function showProgress(done, total, text) {
  $('progress').hidden = false;
  $('bar').style.transform = `scaleX(${done / Math.max(1, total)})`;
  $('progressText').textContent = text;
}

function showError(err) {
  $('error').hidden = false;
  $('error').textContent = err?.message || String(err);
  $('progress').hidden = true;
  $('progressText').textContent = '';
  $('cancel').hidden = true;
  $('rescan').hidden = !params.get('tab') && !state.scan?.tabId && !localFile;
}

function showNote(text) {
  $('note').hidden = false;
  $('note').textContent = text;
}

function cardFor(frame, index) {
  const node = $('card').content.firstElementChild.cloneNode(true);
  node.querySelector('img').src = frame.dataUrl;
  node.querySelector('.time').textContent = formatTime(frame.time);
  if (index < 0) {
    // Still scanning: nothing to act on yet.
    node.querySelectorAll('.pick, .edit, .dl').forEach((el) => (el.hidden = true));
    return node;
  }

  node.dataset.index = index;
  const sel = node.querySelector('.sel');
  sel.checked = state.selected.has(index);
  sel.addEventListener('change', () => {
    sel.checked ? state.selected.add(index) : state.selected.delete(index);
    updateSelection();
  });
  node.querySelector('.time').addEventListener('click', () => jumpTo(frame.time));
  // While selecting, the whole picture toggles instead of searching.
  node.querySelector('.shot').addEventListener('click', () => {
    if (state.selected.size) sel.click();
    else openSearch(index, state.engine, true);
  });
  node.querySelector('.edit').addEventListener('click', async () => {
    const self = await chrome.tabs.getCurrent();
    chrome.tabs.create({
      url: chrome.runtime.getURL(`src/editor.html?scan=${state.scan.id}&i=${index}`),
      index: self.index + 1,
      openerTabId: self.id,
    });
  });
  const dl = node.querySelector('.dl');
  dl.href = frame.dataUrl;
  dl.download = `framehound-${formatTime(frame.time).replace(/:/g, '-')}.jpg`;
  return node;
}

function render() {
  const { frames } = state.scan;
  $('grid').replaceChildren(...frames.map((f, i) => cardFor(f, i)));
  $('grid').classList.remove('live');
  $('engine').hidden = frames.length === 0;
  $('progressText').textContent = `${frames.length} sahne`;
  showEngine();
  $('cancel').hidden = true;
  $('rescan').hidden = state.scan.local ? !localFile : !state.scan.tabId;
  $('source').textContent = state.scan.pageTitle || state.scan.pageUrl || '';
  document.title = `Framehound · ${frames.length} sahne`;
  updateSelection();
}

function updateSelection() {
  const n = state.selected.size;
  const total = state.scan?.frames.length ?? 0;
  $('dock').hidden = n === 0;
  $('grid').classList.toggle('selecting', n > 0);
  if (!n) return showEngine();
  $('selCount').textContent = `${n} seçili`;
  $('selectAll').disabled = n === total;
  showEngine();
}

const SEARCH_ON = { yandex: "Yandex'te ara", lens: "Lens'te ara", bing: "Bing'de ara" };

function showEngine() {
  const label = state.selected.size ? 'Seç' : SEARCH_ON[state.engine];
  $('searchSelected').textContent = SEARCH_ON[state.engine];
  document.querySelectorAll('.card .go > span').forEach((el) => (el.textContent = label));
  document.querySelectorAll('[name="engine"]').forEach((el) => (el.checked = el.value === state.engine));
}

// ---------- actions ----------

async function openSearch(index, engine, active) {
  const self = await chrome.tabs.getCurrent();
  const url = chrome.runtime.getURL(`src/search.html?scan=${state.scan.id}&i=${index}&e=${engine}`);
  return chrome.tabs.create({ url, active, index: self.index + 1, openerTabId: self.id });
}

async function jumpTo(time) {
  if (state.scan.local) {
    if (!localFile) {
      showNote('Yerel video sayfa yenilenince kapanır. Zamana atlamak için dosyayı tekrar sürükle.');
      return;
    }
    localVideo.currentTime = time;
    localVideo.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const { tabId, frameId, srcUrl } = state.scan;
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['src/capture.js'] });
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: (t, s) => window.__framehound.seekTo(t, s),
      args: [time, srcUrl],
    });
    const tab = await chrome.tabs.update(tabId, { active: true });
    chrome.windows.update(tab.windowId, { focused: true });
  } catch {
    showError(new Error('Video sekmesine ulaşılamadı (kapanmış ya da başka sayfaya geçilmiş olabilir).'));
  }
}

function selectFrames(on) {
  state.selected = new Set(on ? state.scan.frames.map((_, i) => i) : []);
  document.querySelectorAll('.card .sel').forEach((cb) => (cb.checked = on));
  updateSelection();
}

$('selectAll').addEventListener('click', () => selectFrames(true));
$('clearSelection').addEventListener('click', () => selectFrames(false));
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.selected.size) selectFrames(false);
});

document.querySelectorAll('[name="engine"]').forEach((el) =>
  el.addEventListener('change', () => {
    state.engine = el.value;
    saveSettings({ defaultEngine: el.value });
    showEngine();
  }),
);

$('searchSelected').addEventListener('click', async () => {
  const indices = [...state.selected].sort((a, b) => b - a); // reverse: tabs end up in order
  if (indices.length > 8 && !confirm(`${indices.length} sekme açılacak. Devam edilsin mi?`)) return;
  const tabs = [];
  for (const i of indices) tabs.push(await openSearch(i, state.engine, false));
  await groupTabs(tabs, state.engine);
});

const GROUP_STYLE = {
  yandex: { title: 'Yandex', color: 'red' },
  lens: { title: 'Lens', color: 'blue' },
  bing: { title: 'Bing', color: 'cyan' },
};

/** Puts one batch of search tabs into a named tab group, so the whole batch
 *  can be collapsed or closed at once. */
async function groupTabs(tabs, engine) {
  try {
    const groupId = await chrome.tabs.group({ tabIds: tabs.map((t) => t.id) });
    const style = GROUP_STYLE[engine] ?? { title: engine, color: 'grey' };
    await chrome.tabGroups.update(groupId, {
      title: `${style.title} · ${tabs.length} kare`,
      color: style.color,
    });
  } catch (err) {
    console.warn('[framehound] tab grouping failed', err);
  }
}

$('cancel').addEventListener('click', async () => {
  if (state.scan?.local) {
    window.__framehound.cancel();
    $('cancel').hidden = true;
    return;
  }
  const { tabId, frameId } = state.scan ?? {};
  if (tabId == null) return;
  await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: () => window.__framehound?.cancel(),
  });
  $('cancel').hidden = true;
});

$('rescan').addEventListener('click', () => {
  if (state.scan?.local || (!state.scan && localFile)) {
    if (localFile) startLocalScan(localFile).catch(showError);
    return;
  }
  const tabId = state.scan?.tabId ?? params.get('tab');
  const next = new URLSearchParams({ tab: String(tabId) });
  if (state.scan?.frameId != null) next.set('frame', String(state.scan.frameId));
  if (state.scan?.srcUrl) next.set('src', state.scan.srcUrl);
  location.search = next.toString();
});

// ---------- boot ----------

async function boot() {
  fillIcons();
  fillIcons($('card').content);
  state.engine = (await getSettings()).defaultEngine;
  if (params.has('local') || ![...params.keys()].length) {
    showLocalPicker();
    return;
  }
  if (params.has('scan')) {
    state.scan = await loadScan(params.get('scan'));
    if (!state.scan) throw new Error('Bu tarama artık kayıtlı değil.');
    render();
    return;
  }
  try {
    await startScan();
  } finally {
    // The page opens in the background so the video keeps rendering.
    const self = await chrome.tabs.getCurrent();
    chrome.tabs.update(self.id, { active: true });
  }
}

boot().catch(showError);
