// Service worker side of video downloads: gathers what the tab has loaded,
// hands the job to the offscreen document and saves the result.
import { sniffed } from './sniffer.js';
import { PRIVATE_URLS } from './hosts.js';

const HEADER_RULES = [1, 2, 3];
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
    Object.assign(video, pageOf(sender));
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
  if (msg?.type === 'fh:setRules') return setRules(msg);
  return null;
}

/** Which page is asking, from the browser and not from the page's own word.
 *  about:blank and srcdoc frames belong to whoever made them, which is not
 *  always the site in the address bar. */
function pageOf({ url, origin, tab }) {
  const sandboxed = !/^https?:/.test(origin ?? ''); // has no cookies of its own
  if (/^https?:/.test(url)) return { pageUrl: url, sandboxed };
  if (sandboxed) throw new Error('Bu çerçevedeki video indirilemiyor.');
  return { pageUrl: new URL(tab.url).origin === origin ? tab.url : `${origin}/`, sandboxed };
}

const fromOffscreen = {
  initiatorDomains: [chrome.runtime.id],
  tabIds: [chrome.tabs.TAB_ID_NONE],
  resourceTypes: ['xmlhttprequest'],
};

/** Rules for the offscreen page's requests while it works for one page; the
 *  browser applies them to every redirect too. Without a page, only the block
 *  on local addresses stays. */
async function setRules({ pageUrl, policy = '', cookieHosts = [] }) {
  const page = pageUrl && new URL(pageUrl);
  const addRules = PRIVATE_URLS.map((regexFilter, i) => ({
    id: GUARD_RULES[i],
    priority: 10,
    // A page may load from the host it is on itself.
    condition: { ...fromOffscreen, regexFilter, ...(page && { excludedRequestDomains: [page.hostname] }) },
    action: { type: 'block' },
  }));
  if (page) {
    addRules.push(...refererRules(page, policy), {
      id: 3,
      condition: { ...fromOffscreen, urlFilter: '|http', ...(cookieHosts.length && { excludedRequestDomains: cookieHosts }) },
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'cookie', operation: 'remove' }] },
    });
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [...HEADER_RULES, ...GUARD_RULES], addRules });
}

/** Many CDNs only answer requests that seem to come from the page itself.
 *  Sends what the browser would by default: the full address to the page's own
 *  origin, only the origin to others, nothing from https to http. */
function refererRules({ href, origin, protocol }, policy) {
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
  const rules = [];
  if (!['no-referrer', 'same-origin'].includes(policy)) rules.push(rule(1, protocol === 'https:' ? '|https:' : '|http', `${origin}/`));
  if (policy !== 'no-referrer') {
    rules.push(rule(2, `|${origin}/`, ['origin', 'strict-origin'].includes(policy) ? `${origin}/` : href.split('#')[0]));
  }
  return rules;
}

// Free the file's memory once Chrome has written it to disk.
chrome.downloads.onChanged.addListener(async ({ id, state }) => {
  if (!state || state.current === 'in_progress') return;
  const [item] = await chrome.downloads.search({ id });
  if (item?.url.startsWith(`blob:${chrome.runtime.getURL('')}`)) {
    chrome.runtime.sendMessage({ type: 'fh:offscreen:release', url: item.url }).catch(() => {});
  }
});
