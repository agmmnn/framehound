// Service worker side of video downloads: gathers what the tab has loaded,
// hands the job to the offscreen document and saves the result.
import { sniffed } from './sniffer.js';
import { PRIVATE_URLS } from './hosts.js';

const REFERER_RULES = [1, 2];
const GUARD_RULES = PRIVATE_URLS.map((_, i) => 10 + i);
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
    // From the browser, not from the page's own word.
    video.pageUrl = /^https?:/.test(sender.url) ? sender.url : sender.tab.url;
    await guardPrivateHosts(video.pageUrl);
    const seen = await sniffed(sender.tab.id);
    const known = new Map(video.candidates.map((c) => [c.url, c]));
    for (const s of seen) {
      const c = known.get(s.url);
      if (c) c.at = s.at;
      else if (s.frameId === sender.frameId || video.alone) known.set(s.url, s);
    }
    // Hosts this tab really loaded media from.
    video.observed = [...new Set(seen.map((s) => new URL(s.url).host))];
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
  if (msg?.type === 'fh:setReferer') return setReferer(msg.pageUrl, msg.policy);
  return null;
}

const fromOffscreen = {
  initiatorDomains: [chrome.runtime.id],
  tabIds: [chrome.tabs.TAB_ID_NONE],
  resourceTypes: ['xmlhttprequest'],
};

/** Many CDNs only answer requests that seem to come from the page itself.
 *  Sends what the browser would by default: the full address to the page's own
 *  origin, only the origin to others, nothing from https to http. */
async function setReferer(pageUrl, policy = '') {
  const addRules = [];
  if (pageUrl) {
    const { origin, protocol } = new URL(pageUrl);
    const rule = (id, urlFilter, referer) => ({
      id,
      priority: id,
      condition: { ...fromOffscreen, urlFilter },
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'referer', operation: 'set', value: referer },
          { header: 'origin', operation: 'set', value: origin },
        ],
      },
    });
    if (!['no-referrer', 'same-origin'].includes(policy)) addRules.push(rule(1, protocol === 'https:' ? '|https:' : '|http', `${origin}/`));
    if (policy !== 'no-referrer') {
      const full = ['origin', 'strict-origin'].includes(policy) ? `${origin}/` : pageUrl.split('#')[0];
      addRules.push(rule(2, `|${origin}/`, full));
    }
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: REFERER_RULES, addRules });
}

/** Blocks our own fetches to the local network, redirects included, except to
 *  the host the page itself is on. */
async function guardPrivateHosts(pageUrl) {
  const { hostname } = new URL(pageUrl);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: GUARD_RULES,
    addRules: PRIVATE_URLS.map((regexFilter, i) => ({
      id: GUARD_RULES[i],
      priority: 10,
      condition: { ...fromOffscreen, regexFilter, excludedRequestDomains: [hostname] },
      action: { type: 'block' },
    })),
  });
}

// Free the file's memory once Chrome has written it to disk.
chrome.downloads.onChanged.addListener(async ({ id, state }) => {
  if (!state || state.current === 'in_progress') return;
  const [item] = await chrome.downloads.search({ id });
  if (item?.url.startsWith(`blob:${chrome.runtime.getURL('')}`)) {
    chrome.runtime.sendMessage({ type: 'fh:offscreen:release', url: item.url }).catch(() => {});
  }
});
