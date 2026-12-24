// YouTube downloads are handed to the user's own yt-dlp through a small native
// helper (native/install.py). One connection per download; closing it cancels.

const HOST = 'com.framehound.ytdlp';
const ports = new Map(); // job id -> port

export function startYtdlp({ job, id, action, choice }, sender) {
  const report = (status) =>
    chrome.tabs
      .sendMessage(sender.tab.id, { ...status, type: 'fh:downloadStatus', job }, { frameId: sender.frameId })
      .catch(() => {});

  const port = chrome.runtime.connectNative(HOST);
  ports.set(job, port);
  let finished = false;
  port.onMessage.addListener((msg) => {
    report(msg);
    if (msg.done || msg.error || msg.menu) {
      finished = true;
      ports.delete(job);
      port.disconnect();
    }
  });
  port.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message ?? '';
    if (finished || !ports.delete(job)) return;
    report({
      error: /not found|forbidden/i.test(reason)
        ? 'yt-dlp bağlantısı kurulu değil. Eklenti klasöründe şunu çalıştır: python3 native/install.py'
        : `yt-dlp yardımcısı kapandı. ${reason}`,
    });
  });
  port.postMessage({ id, action, choice });
}

export function cancelYtdlp(job) {
  const port = ports.get(job);
  ports.delete(job);
  port?.disconnect();
  return !!port;
}
