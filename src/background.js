// Framehound service worker: entry points (popup, context menu, shortcuts),
// image grabbing for right-click / screenshot search, and the screenshot
// fallback for videos whose canvas is CORS-tainted.
import { saveImage } from './store.js';
import { captureFullPage } from './fullpage.js';
import { startSniffer } from './sniffer.js';
import { startYtdlp, cancelYtdlp } from './ytdlp.js';
import { startDownload, handleDownloadMessage } from './downloads.js';

startSniffer();

const RESULTS_PAGE = 'src/results.html';
const ENGINES = { yandex: "Yandex'te ara", lens: "Google Lens'te ara", bing: "Bing'de ara" };

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  const menu = (id, title, contexts) => chrome.contextMenus.create({ id, title, contexts });
  const separator = (id, contexts) => chrome.contextMenus.create({ id, type: 'separator', contexts });

  // Chrome nests these under "Framehound" by itself, so the list stays flat
  // and the titles carry no prefix.
  for (const [engine, label] of Object.entries(ENGINES)) menu(`fh-image:${engine}`, label, ['image']);
  menu('fh-image:all', 'Hepsinde ara', ['image']);
  separator('fh-sep-image', ['image']);
  menu('fh-image:edit', 'Kırp / aynala…', ['image']);

  menu('fh-scan-video', 'Videoyu tara', ['video']);
  separator('fh-sep-video', ['video']);
  menu('fh-frame:yandex', "Bu kareyi Yandex'te ara", ['video']);
  menu('fh-frame:edit', 'Bu kareyi kırp / aynala…', ['video']);

  const everywhere = ['page', 'frame', 'selection', 'link', 'image', 'video'];
  menu('fh-screenshot', 'Ekrandan bölge seç…', everywhere);
  menu('fh-fullpage', 'Tüm sayfanın görüntüsünü al', everywhere);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  const id = String(info.menuItemId);
  const run = async () => {
    if (id === 'fh-scan-video') return openResults(tab, { frameId: info.frameId, src: info.srcUrl });
    if (id === 'fh-screenshot') return screenshotSearch(tab);
    if (id === 'fh-fullpage') return fullPageShot(tab);
    if (id.startsWith('fh-frame:')) {
      return openImage(tab, await grabVideoFrame(tab, info.frameId, info.srcUrl), id.slice('fh-frame:'.length));
    }
    if (id.startsWith('fh-image:')) {
      return openImage(tab, await grabImage(tab, info.frameId, info.srcUrl), id.slice('fh-image:'.length));
    }
  };
  run().catch((err) => notifyError(tab, err));
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  tab ??= (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab) return;
  if (command === 'scan-video') openResults(tab);
  if (command === 'screenshot-search') screenshotSearch(tab).catch((err) => notifyError(tab, err));
  if (command === 'full-page') fullPageShot(tab).catch((err) => notifyError(tab, err));
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'fh:scanVideo') {
    openResults(sender.tab, { frameId: sender.frameId, src: msg.src });
    return false;
  }
  if (msg?.type === 'fh:needOverlay') {
    chrome.scripting
      .executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId] }, files: ['src/overlay.js'] })
      .catch(() => {});
    return false;
  }
  if (msg?.type === 'fh:offscreenIdle') {
    chrome.offscreen.closeDocument().catch(() => {});
    return false;
  }
  if (msg?.type === 'fh:ytdlp') {
    startYtdlp(msg, sender);
    return false;
  }
  if (msg?.type === 'fh:downloadCancel' && cancelYtdlp(msg.job)) return false;
  if (msg?.type === 'fh:download') {
    startDownload(msg, sender)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ error: String(err?.message || err) }));
    return true;
  }
  const handled = handleDownloadMessage(msg, sender);
  if (handled) {
    handled.then((r) => sendResponse(r ?? { ok: true })).catch((err) => sendResponse({ error: String(err?.message || err) }));
    return true;
  }
  if (msg?.type === 'fh:openResults') {
    chrome.tabs.get(msg.tabId).then((tab) => openResults(tab));
    return false;
  }
  if (msg?.type === 'fh:fullpage') {
    // The popup closes right away, so errors go to the badge.
    chrome.tabs.get(msg.tabId).then((tab) => fullPageShot(tab).catch((err) => notifyError(tab, err)));
    return false;
  }
  if (msg?.type === 'fh:screenshot') {
    chrome.tabs
      .get(msg.tabId)
      .then(screenshotSearch)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ error: String(err?.message || err) }));
    return true;
  }
  if (msg?.type === 'fh:captureRect') {
    captureRect(sender.tab, msg.rect, msg.dpr, msg.maxWidth)
      .then((dataUrl) => sendResponse({ dataUrl }))
      .catch((err) => sendResponse({ error: String(err?.message || err) }));
    return true; // async response
  }
  return false;
});

// ---------- image sources ----------

/** Right-clicked image. Fetched from the extension first (host permissions
 *  skip CORS); blob: URLs and cookie-protected images are read inside the
 *  page instead. */
async function grabImage(tab, frameId, srcUrl) {
  let blob = null;
  if (/^(https?|data):/.test(srcUrl)) {
    blob = await fetch(srcUrl).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
  }
  let dataUrl = blob?.type.startsWith('image/') ? await toJpegDataUrl(blob) : null;
  if (!dataUrl) {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [frameId ?? 0] },
      func: readImageInPage,
      args: [srcUrl],
    });
    dataUrl = result;
  }
  if (!dataUrl) throw new Error('Görsel okunamadı.');
  return { dataUrl, title: tab.title, pageUrl: tab.url, srcUrl };
}

/** Runs in the page: fetch with the page's own cookies, or redraw the <img>. */
async function readImageInPage(src) {
  try {
    const blob = await (await fetch(src)).blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    const img = [...document.images].find((i) => i.currentSrc === src || i.src === src);
    if (!img) return null;
    try {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return c.toDataURL('image/jpeg', 0.92);
    } catch {
      return null; // tainted
    }
  }
}

async function grabVideoFrame(tab, frameId, srcUrl) {
  const target = { tabId: tab.id, frameIds: [frameId ?? 0] };
  await chrome.scripting.executeScript({ target, files: ['src/capture.js'] });
  const [{ result }] = await chrome.scripting.executeScript({
    target,
    func: (s) => window.__framehound.grabCurrent(s, 1920),
    args: [srcUrl ?? null],
  });
  return { dataUrl: result.dataUrl, time: result.time, title: tab.title, pageUrl: tab.url };
}

/** Screenshot of the visible part of the tab, opened in the crop editor. */
async function screenshotSearch(tab) {
  await hideOverlay(tab);
  const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const dataUrl = await toJpegDataUrl(await (await fetch(shot)).blob());
  return openImage(tab, { dataUrl, title: tab.title, pageUrl: tab.url }, 'edit');
}

/** The whole page, top to bottom, opened in the editor to crop or download. */
let fullPageBusy = false;
async function fullPageShot(tab) {
  if (fullPageBusy) throw new Error('Zaten bir sayfa yakalanıyor.');
  fullPageBusy = true;
  const badge = (text) => chrome.action.setBadgeText({ text, tabId: tab.id }).catch(() => {});
  try {
    chrome.action.setBadgeBackgroundColor({ color: '#233e7c', tabId: tab.id });
    const { blob, truncated } = await captureFullPage(
      tab,
      () => captureVisible(tab),
      (done) => badge(`${Math.round(done * 100)}%`),
    );
    const image = { dataUrl: await blobToDataUrl(blob), title: tab.title, pageUrl: tab.url, truncated };
    return await openImage(tab, image, 'edit');
  } finally {
    fullPageBusy = false;
    badge('');
  }
}

/** Saves the image and opens the editor, one engine, or all of them. */
async function openImage(tab, image, action) {
  const id = await saveImage(image);
  if (action === 'all') return openAllEngines(tab, id);
  const page = action === 'edit' ? `src/editor.html?img=${id}` : `src/search.html?img=${id}&e=${action}`;
  return chrome.tabs.create({ url: chrome.runtime.getURL(page), index: tab.index + 1, openerTabId: tab.id });
}

/** One tab per engine, grouped so they can be closed together. */
async function openAllEngines(tab, id) {
  const tabIds = [];
  for (const [i, engine] of Object.keys(ENGINES).entries()) {
    const created = await chrome.tabs.create({
      url: chrome.runtime.getURL(`src/search.html?img=${id}&e=${engine}`),
      index: tab.index + 1 + i,
      openerTabId: tab.id,
      active: i === 0,
    });
    tabIds.push(created.id);
  }
  const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId: tab.windowId } });
  await chrome.tabGroups.update(groupId, { title: 'Görsel arama', color: 'blue' });
}

/** Normalises any image (webp, avif, png, gif...) to a JPEG data URL. */
async function toJpegDataUrl(blob) {
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // transparent PNGs would turn black in JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    return blobToDataUrl(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 }));
  } catch {
    return blob.type.startsWith('image/') ? blobToDataUrl(blob) : null; // e.g. SVG
  }
}

async function blobToDataUrl(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:${blob.type || 'image/jpeg'};base64,${btoa(bin)}`;
}

/** No popup to show errors in: flash the badge and log. */
function notifyError(tab, err) {
  console.warn('[framehound]', err);
  chrome.action.setBadgeBackgroundColor({ color: '#ef6b5b', tabId: tab.id });
  chrome.action.setBadgeText({ text: '!', tabId: tab.id });
  chrome.action.setTitle({ title: `Framehound: ${err?.message || err}`, tabId: tab.id });
  setTimeout(() => {
    chrome.action.setBadgeText({ text: '', tabId: tab.id });
    chrome.action.setTitle({ title: 'Framehound', tabId: tab.id });
  }, 6000);
}

/** Opens the results page next to the video tab. It stays in the background
 *  while scanning so the video tab keeps rendering, then activates itself. */
function openResults(tab, { frameId, src } = {}) {
  const params = new URLSearchParams({ tab: String(tab.id) });
  if (Number.isInteger(frameId)) params.set('frame', String(frameId));
  if (src) params.set('src', src);
  chrome.tabs.create({
    url: chrome.runtime.getURL(`${RESULTS_PAGE}?${params}`),
    index: tab.index + 1,
    openerTabId: tab.id,
    active: false,
  });
}

/** Keeps the on-video buttons out of screenshots. */
async function hideOverlay(tab) {
  const reply = chrome.tabs.sendMessage(tab.id, { type: 'fh:overlayHide' }).catch(() => {});
  await Promise.race([reply, new Promise((r) => setTimeout(r, 200))]);
}

// captureVisibleTab is limited to ~2 calls per second.
let lastCapture = 0;
async function captureVisible(tab) {
  const wait = lastCapture + 550 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  await hideOverlay(tab);
  lastCapture = Date.now();

  const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  return createImageBitmap(await (await fetch(shot)).blob());
}

async function captureRect(tab, rect, dpr, maxWidth) {
  if (!tab) throw new Error('Sekme bulunamadı');
  const bitmap = await captureVisible(tab);

  const sx = Math.max(0, Math.round(rect.x * dpr));
  const sy = Math.max(0, Math.round(rect.y * dpr));
  const sw = Math.min(bitmap.width - sx, Math.round(rect.width * dpr));
  const sh = Math.min(bitmap.height - sy, Math.round(rect.height * dpr));
  if (sw < 8 || sh < 8) throw new Error('Video ekranda görünmüyor');

  const scale = Math.min(1, maxWidth / sw);
  const canvas = new OffscreenCanvas(Math.round(sw * scale), Math.round(sh * scale));
  canvas.getContext('2d').drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
  return blobToDataUrl(blob);
}
