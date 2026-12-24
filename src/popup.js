import { getSettings, saveSettings, latestScanId, saveImage } from './store.js';
import { fillIcons } from './icons.js';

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

const $ = (id) => document.getElementById(id);
const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const openPage = (path) => chrome.tabs.create({ url: chrome.runtime.getURL(path) });

const DETAIL = {
  fast: { samples: 60, maxFrames: 12, threshold: 14, hint: 'En fazla 12 sahne. Kısa videolar için.' },
  normal: { samples: 120, maxFrames: 24, threshold: 12, hint: 'En fazla 24 sahne.' },
  fine: { samples: 300, maxFrames: 60, threshold: 9, hint: 'En fazla 60 sahne. Uzun videolarda daha yavaş.' },
};

function fail(err) {
  $('status').textContent = err?.message || String(err);
  $('status').hidden = false;
}

function setUpActions() {
  $('scan').addEventListener('click', async () => {
    const tab = await activeTab();
    if (tab) chrome.runtime.sendMessage({ type: 'fh:openResults', tabId: tab.id });
    window.close();
  });

  const quick = document.querySelectorAll('[data-quick]');
  quick.forEach((btn) =>
    btn.addEventListener('click', async () => {
      quick.forEach((b) => (b.disabled = true));
      $('status').hidden = true;
      try {
        const { id, tab } = await grabCurrentFrame();
        const action = btn.dataset.quick;
        const page = action === 'edit' ? `src/editor.html?img=${id}` : `src/search.html?img=${id}&e=${action}`;
        await chrome.tabs.create({ url: chrome.runtime.getURL(page), index: tab.index + 1, openerTabId: tab.id });
        window.close();
      } catch (err) {
        fail(err);
        quick.forEach((b) => (b.disabled = false));
      }
    }),
  );

  $('screenshot').addEventListener('click', async () => {
    const tab = await activeTab();
    const res = await chrome.runtime.sendMessage({ type: 'fh:screenshot', tabId: tab.id });
    if (res?.error) fail('Bu sayfanın görüntüsü alınamıyor.');
    else window.close();
  });
  $('fullpage').addEventListener('click', async () => {
    const tab = await activeTab();
    if (tab) await chrome.runtime.sendMessage({ type: 'fh:fullpage', tabId: tab.id }).catch(() => {});
    window.close();
  });
  $('local').addEventListener('click', () => openPage('src/results.html?local=1').then(() => window.close()));
}

function setUpSettings(settings) {
  const show = (open) => {
    $('home').hidden = open;
    $('settings').hidden = !open;
    $(open ? 'closeSettings' : 'openSettings').focus({ focusVisible: false });
  };
  $('openSettings').addEventListener('click', () => show(true));
  $('closeSettings').addEventListener('click', () => show(false));

  $('overlay').checked = settings.overlay;
  $('overlay').addEventListener('change', () => saveSettings({ overlay: $('overlay').checked }));

  const current = Object.keys(DETAIL).find((k) => ['samples', 'maxFrames', 'threshold'].every((f) => DETAIL[k][f] === settings[f]));
  $('detailHint').textContent = current ? DETAIL[current].hint : `Özel: en fazla ${settings.maxFrames} sahne.`;
  document.querySelectorAll('[name="detail"]').forEach((radio) => {
    radio.checked = radio.value === current;
    radio.addEventListener('change', () => {
      const { hint, ...values } = DETAIL[radio.value];
      $('detailHint').textContent = hint;
      saveSettings(values);
    });
  });
  $('shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));
}

/** Dims the video actions when the page clearly has none. */
async function checkForVideo() {
  const tab = await activeTab();
  const found = await chrome.scripting
    .executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => (window.__fhVideos ? window.__fhVideos.all().length : document.querySelectorAll('video').length) > 0,
    })
    .then((frames) => frames.some((f) => f.result))
    .catch(() => false);
  if (found) return;
  $('video').classList.add('none');
  $('video').querySelectorAll('button').forEach((b) => (b.disabled = true));
}

async function init() {
  fillIcons();
  setUpActions();
  checkForVideo();
  const [settings, commands, lastId] = await Promise.all([getSettings(), chrome.commands.getAll(), latestScanId()]);
  setUpSettings(settings);
  for (const c of commands) {
    const el = document.querySelector(`[data-command="${c.name}"]`);
    if (el) el.textContent = c.shortcut;
  }
  if (lastId) {
    $('last').disabled = false;
    $('last').addEventListener('click', () => openPage(`src/results.html?scan=${lastId}`).then(() => window.close()));
  }
}

init();
