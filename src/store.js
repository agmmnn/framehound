// Scan results live in chrome.storage.local so result pages and search tabs
// can reload them. Only the most recent scans are kept.

const KEEP_SCANS = 10;
const INDEX_KEY = 'scans:index';

export const DEFAULT_SETTINGS = {
  maxFrames: 24,
  samples: 120,
  threshold: 12,
  defaultEngine: 'yandex',
  overlay: true, // download button on videos
};

export async function getSettings() {
  const { settings } = await chrome.storage.sync.get('settings');
  return { ...DEFAULT_SETTINGS, ...settings };
}

export async function saveSettings(patch) {
  const current = await getSettings();
  await chrome.storage.sync.set({ settings: { ...current, ...patch } });
}

export async function saveScan(scan) {
  const { [INDEX_KEY]: index = [] } = await chrome.storage.local.get(INDEX_KEY);
  const next = [scan.id, ...index.filter((id) => id !== scan.id)];
  const drop = next.splice(KEEP_SCANS);
  await chrome.storage.local.set({ [`scan:${scan.id}`]: scan, [INDEX_KEY]: next });
  if (drop.length) await chrome.storage.local.remove(drop.map((id) => `scan:${id}`));
}

export async function loadScan(id) {
  const key = `scan:${id}`;
  return (await chrome.storage.local.get(key))[key] ?? null;
}

// Single images (current-frame grabs, crops, mirrored copies) that search
// tabs and the editor load by id. Only the most recent ones are kept.
const KEEP_IMAGES = 40;
const IMAGE_INDEX_KEY = 'images:index';

export async function saveImage(image) {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const { [IMAGE_INDEX_KEY]: index = [] } = await chrome.storage.local.get(IMAGE_INDEX_KEY);
  const next = [id, ...index];
  const drop = next.splice(KEEP_IMAGES);
  await chrome.storage.local.set({ [`img:${id}`]: { id, createdAt: Date.now(), ...image }, [IMAGE_INDEX_KEY]: next });
  if (drop.length) await chrome.storage.local.remove(drop.map((d) => `img:${d}`));
  return id;
}

export async function loadImage(id) {
  const key = `img:${id}`;
  return (await chrome.storage.local.get(key))[key] ?? null;
}

/** Resolves an image from URL params: either ?img=<id> or ?scan=<id>&i=<n>.
 *  Returns { dataUrl, time, title } or null. */
export async function imageFromParams(params) {
  if (params.has('img')) return loadImage(params.get('img'));
  const scan = await loadScan(params.get('scan'));
  const frame = scan?.frames?.[Number(params.get('i'))];
  return frame ? { ...frame, title: scan.pageTitle } : null;
}

export async function latestScanId() {
  const { [INDEX_KEY]: index = [] } = await chrome.storage.local.get(INDEX_KEY);
  return index[0] ?? null;
}

export function formatTime(sec) {
  if (sec == null || !Number.isFinite(sec)) return 'canlı';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
