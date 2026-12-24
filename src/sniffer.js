// Remembers which video streams each tab has loaded. Streaming players only
// expose a useless blob: URL, so this is how their real source is found.

const KEEP = 80;
const MANIFEST_TYPE = /mpegurl|dash\+xml/i;
const MANIFEST_URL = /\.(m3u8|mpd)(?=$|[?#/])/i;
const FILE_URL = /\.(mp4|m4v|webm|mov)(?=$|[?#])/i;
const FILE_TYPE = /^(video\/(mp4|webm|quicktime|x-m4v)|audio\/mp4)/i;
const SEGMENT_URL = /\.(ts|m4s|cmfv|cmfa|aac)(?=$|[?#])/i;

const keyOf = (tabId) => `media:${tabId}`;
let queue = Promise.resolve(); // storage updates must not overlap

function update(tabId, change) {
  queue = queue
    .then(async () => {
      const key = keyOf(tabId);
      const { [key]: list = [] } = await chrome.storage.session.get(key);
      const next = change(list);
      if (next) await chrome.storage.session.set({ [key]: next });
    })
    .catch((err) => console.warn('[framehound] sniffer', err));
  return queue;
}

export function startSniffer() {
  const urls = ['http://*/*', 'https://*/*'];

  chrome.webRequest.onBeforeRequest.addListener(
    ({ tabId }) => {
      if (tabId >= 0) update(tabId, (list) => (list.length ? [] : null));
    },
    { urls, types: ['main_frame'] },
  );

  const onResponse = (req) => {
      if (req.tabId < 0 || req.statusCode >= 400 || SEGMENT_URL.test(req.url)) return;
      const type = req.responseHeaders?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
      const manifest = MANIFEST_TYPE.test(type) || MANIFEST_URL.test(req.url);
      if (!manifest && !FILE_TYPE.test(type) && !FILE_URL.test(req.url)) return;
      const url = wholeFile(req.url);
      if (/^(audio|image|font)\//.test(type) && !manifest && !/mp4/.test(type)) return;
      const entry = { url, from: 'network', frameId: req.frameId, at: Date.now() };
      update(req.tabId, (list) => [entry, ...list.filter((e) => e.url !== url)].slice(0, KEEP));
  };
  // Filtered by Chrome itself: otherwise every request of every page would
  // wake this service worker up.
  chrome.webRequest.onResponseStarted.addListener(onResponse, { urls, types: ['media'] }, ['responseHeaders']);
  chrome.webRequest.onResponseStarted.addListener(
    onResponse,
    {
      urls: ['m3u8', '.mpd', '.mp4', '.m4v', '.webm', '.mov', 'manifest', 'playlist', 'bytestart='].flatMap((s) => [`http://*/*${s}*`, `https://*/*${s}*`]),
      types: ['xmlhttprequest', 'other'],
    },
    ['responseHeaders'],
  );

  chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(keyOf(tabId)));
}

/** Some CDNs (Meta) put the byte range in the query; drop it to get the file. */
function wholeFile(url) {
  return /[?&]bytestart=/.test(url) ? url.replace(/([?&])(bytestart|byteend)=\d+&?/g, '$1').replace(/[?&]+$/, '') : url;
}

export async function sniffed(tabId) {
  await queue;
  const key = keyOf(tabId);
  return (await chrome.storage.session.get(key))[key] ?? [];
}
