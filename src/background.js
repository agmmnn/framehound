// Framehound service worker: entry points (popup, context menu, shortcuts),
// image grabbing for right-click / screenshot search, and the screenshot
// fallback for videos whose canvas is CORS-tainted.
import { saveImage } from './store.js';

const RESULTS_PAGE = 'src/results.html';
const ENGINES = { yandex: 'Yandex', lens: 'Google Lens', bing: 'Bing' };

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  const menu = (props) => chrome.contextMenus.create(props);

  // Images: search directly with an engine, or open the crop editor.
  menu({ id: 'fh-image', title: 'Framehound: görseli ara', contexts: ['image'] });
  for (const [engine, label] of Object.entries(ENGINES)) {
    menu({ id: `fh-image:${engine}`, parentId: 'fh-image', title: label, contexts: ['image'] });
  }
  menu({ id: 'fh-image-sep', parentId: 'fh-image', type: 'separator', contexts: ['image'] });
  menu({ id: 'fh-image:edit', parentId: 'fh-image', title: 'Kırp / aynala…', contexts: ['image'] });

  // Videos: full scan, or just the frame on screen.
  menu({ id: 'fh-scan-video', title: 'Framehound: bu videoyu tara', contexts: ['video'] });
  menu({ id: 'fh-video-frame', title: 'Framehound: ekrandaki kareyi kırp ve ara', contexts: ['video'] });

  // Anywhere: screenshot of the visible tab, then pick a region.
  menu({ id: 'fh-screenshot', title: 'Framehound: ekran görüntüsü al ve bölge ara', contexts: ['page', 'frame', 'selection', 'link'] });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab) return;
  const id = String(info.menuItemId);
  const run = async () => {
    if (id === 'fh-scan-video') return openResults(tab, { frameId: info.frameId, src: info.srcUrl });
    if (id === 'fh-video-frame') return openImage(tab, await grabVideoFrame(tab, info.frameId, info.srcUrl), 'edit');
    if (id === 'fh-screenshot') return screenshotSearch(tab);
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
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'fh:openResults') {
    chrome.tabs.get(msg.tabId).then((tab) => openResults(tab));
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
  const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const dataUrl = await toJpegDataUrl(await (await fetch(shot)).blob());
  return openImage(tab, { dataUrl, title: tab.title, pageUrl: tab.url }, 'edit');
}

/** Saves the image and opens either the editor or an engine's search tab. */
async function openImage(tab, image, action) {
  const id = await saveImage(image);
  const page = action === 'edit' ? `src/editor.html?img=${id}` : `src/search.html?img=${id}&e=${action}`;
  return chrome.tabs.create({ url: chrome.runtime.getURL(page), index: tab.index + 1, openerTabId: tab.id });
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

// captureVisibleTab is limited to ~2 calls per second.
let lastCapture = 0;
async function captureRect(tab, rect, dpr, maxWidth) {
  if (!tab) throw new Error('Sekme bulunamadı');
  const wait = lastCapture + 550 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCapture = Date.now();

  const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const bitmap = await createImageBitmap(await (await fetch(shot)).blob());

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
