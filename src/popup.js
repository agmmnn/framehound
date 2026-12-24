import { getSettings, saveSettings, latestScanId, saveImage } from './store.js';

/** Grabs the frame currently showing in the active tab's main video. */
async function grabCurrentFrame() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('Aktif sekme yok.');
  const tabId = tab.id;
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['src/capture.js'] });
  } catch {
    throw new Error('Bu sayfaya erişilemiyor (tarayıcı sayfası ya da dosya erişimi kapalı).');
  }
  const probes = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => window.__framehound?.probe(null) ?? null,
  });
  const best = probes.filter((p) => p.result).sort((a, b) => b.result.area - a.result.area)[0];
  if (!best) throw new Error('Bu sayfada video bulunamadı.');
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [best.frameId] },
    func: () => window.__framehound.grabCurrent(null, 1920),
  });
  if (!result?.dataUrl) throw new Error('Kare alınamadı.');
  const id = await saveImage({ dataUrl: result.dataUrl, time: result.time, title: tab.title, pageUrl: tab.url });
  return { id, tab };
}

const FIELDS = ['maxFrames', 'samples', 'threshold'];

async function init() {
  const settings = await getSettings();
  for (const key of FIELDS) {
    const input = document.getElementById(key);
    input.value = settings[key];
    input.addEventListener('change', () => {
      const n = Math.round(Number(input.value));
      const clamped = Math.min(Number(input.max), Math.max(Number(input.min), n || settings[key]));
      input.value = clamped;
      saveSettings({ [key]: clamped });
    });
  }

  document.getElementById('scan').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) chrome.runtime.sendMessage({ type: 'fh:openResults', tabId: tab.id });
    window.close();
  });

  document.getElementById('local').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/results.html?local=1') });
    window.close();
  });

  const quickStatus = document.getElementById('quickStatus');
  document.querySelectorAll('[data-quick]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      document.querySelectorAll('[data-quick]').forEach((b) => (b.disabled = true));
      quickStatus.hidden = true;
      try {
        const { id, tab } = await grabCurrentFrame();
        const action = btn.dataset.quick;
        const page = action === 'edit' ? `src/editor.html?img=${id}` : `src/search.html?img=${id}&e=${action}`;
        await chrome.tabs.create({ url: chrome.runtime.getURL(page), index: tab.index + 1, openerTabId: tab.id });
        window.close();
      } catch (err) {
        quickStatus.textContent = err.message || String(err);
        quickStatus.hidden = false;
        document.querySelectorAll('[data-quick]').forEach((b) => (b.disabled = false));
      }
    }),
  );

  document.getElementById('screenshot').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const res = await chrome.runtime.sendMessage({ type: 'fh:screenshot', tabId: tab.id });
    if (res?.error) {
      const shotStatus = document.getElementById('shotStatus');
      shotStatus.textContent = `Ekran görüntüsü alınamadı: ${res.error}`;
      shotStatus.hidden = false;
      return;
    }
    window.close();
  });

  document.getElementById('fullpage').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) await chrome.runtime.sendMessage({ type: 'fh:fullpage', tabId: tab.id }).catch(() => {});
    window.close();
  });

  const lastId = await latestScanId();
  if (lastId) {
    const last = document.getElementById('last');
    last.hidden = false;
    last.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL(`src/results.html?scan=${lastId}`) });
      window.close();
    });
  }
}

init();
