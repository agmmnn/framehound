// Service worker side of video downloads: gathers what the tab has loaded,
// hands the job to the offscreen document and saves the result.
import { sniffed } from './sniffer.js';

const REFERER_RULE = 1;
const OFFSCREEN = 'src/offscreen.html';

let creating = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= chrome.offscreen
    .createDocument({ url: OFFSCREEN, reasons: ['BLOBS'], justification: 'Joins video segments into one file.' })
    .finally(() => (creating = null));
  await creating;
}

export async function startDownload({ type, video, ...request }, sender) {
  if (video) {
    const seen = await sniffed(sender.tab.id);
    const known = new Map(video.candidates.map((c) => [c.url, c]));
    for (const s of seen) {
      const c = known.get(s.url);
      if (c) c.at = s.at;
      else if (s.frameId === sender.frameId || video.alone) known.set(s.url, s);
    }
    video.candidates = [...known.values()];
    if (sender.frameId !== 0) video.title = sender.tab.title || video.title;
  }
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({
    ...request,
    type: 'fh:offscreen:start',
    video,
    target: { tabId: sender.tab.id, frameId: sender.frameId },
  });
  if (!res?.ok) throw new Error('İndirici başlatılamadı, tekrar dene.');
}

/** Returns a promise when the message belongs to downloads, else null. */
export function handleDownloadMessage(msg, sender) {
  if (msg?.type === 'fh:downloadCancel') {
    return chrome.runtime.sendMessage({ type: 'fh:offscreen:cancel', job: msg.job }).catch(() => {});
  }
  // The rest is only accepted from our own offscreen page.
  if (sender.url !== chrome.runtime.getURL(OFFSCREEN)) return null;
  if (msg?.type === 'fh:jobStatus') {
    const { target, type, ...status } = msg;
    return chrome.tabs
      .sendMessage(target.tabId, { ...status, type: 'fh:downloadStatus' }, { frameId: target.frameId })
      .catch(() => {});
  }
  if (msg?.type === 'fh:saveFile') return chrome.downloads.download({ url: msg.url, filename: msg.filename }).then(() => {});
  if (msg?.type === 'fh:setReferer') return setReferer(msg.pageUrl);
  return null;
}

/** Many CDNs only answer requests that seem to come from the page itself.
 *  Applies to requests made outside any tab, i.e. our offscreen document. */
async function setReferer(pageUrl) {
  const rule = pageUrl && {
    id: REFERER_RULE,
    condition: {
      initiatorDomains: [chrome.runtime.id],
      tabIds: [chrome.tabs.TAB_ID_NONE],
      resourceTypes: ['xmlhttprequest'],
    },
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        { header: 'referer', operation: 'set', value: pageUrl.split('#')[0] },
        { header: 'origin', operation: 'set', value: new URL(pageUrl).origin },
      ],
    },
  };
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [REFERER_RULE], addRules: rule ? [rule] : [] });
}

// Free the file's memory once Chrome has written it to disk.
chrome.downloads.onChanged.addListener(async ({ id, state }) => {
  if (!state || state.current === 'in_progress') return;
  const [item] = await chrome.downloads.search({ id });
  if (item?.url.startsWith(`blob:${chrome.runtime.getURL('')}`)) {
    chrome.runtime.sendMessage({ type: 'fh:offscreen:release', url: item.url }).catch(() => {});
  }
});
