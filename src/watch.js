// The only script that runs on every page, so it has to cost next to nothing:
// no observers, no timers in the common case. It waits for a video to appear
// and only then asks for the download button (overlay.js) to be loaded.
(() => {
  if (window.__fhVideos) return;

  const MEDIA_EVENTS = ['loadstart', 'loadedmetadata', 'play'];
  const videos = new Set();
  const roots = new WeakSet(); // shadow roots we already listen to
  let requested = false;

  const shadowOf = (el) => {
    try {
      return chrome.dom?.openOrClosedShadowRoot(el) ?? el.shadowRoot;
    } catch {
      return el.shadowRoot;
    }
  };

  function add(video) {
    if (videos.has(video)) return;
    videos.add(video);
    if (api.onAdd) api.onAdd(video);
    else if (!requested && innerWidth >= 180 && innerHeight >= 100) {
      requested = true;
      chrome.runtime.sendMessage({ type: 'fh:needOverlay' }).catch(() => {});
    }
  }

  // Media events don't bubble but can be captured, so any video that starts
  // loading reports itself.
  const onMedia = (e) => {
    if (e.target instanceof HTMLVideoElement) add(e.target);
  };
  function listen(root) {
    if (roots.has(root)) return;
    roots.add(root);
    for (const type of MEDIA_EVENTS) root.addEventListener(type, onMedia, { capture: true, passive: true });
    root.querySelectorAll('video').forEach(add);
  }

  /** Walks the page for shadow roots, which hide their media events. */
  function* walk(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let el = walker.nextNode(); el; el = walker.nextNode()) {
      if (el.localName.includes('-')) {
        const shadow = shadowOf(el);
        if (shadow) {
          listen(shadow);
          yield* walk(shadow);
        }
      }
      yield;
    }
  }

  // Done in short idle slices, and less and less often while nothing turns up.
  let delay = 4000;
  let lastUrl = location.href;
  function sweep() {
    if (!chrome.runtime?.id) return; // extension was reloaded
    const found = videos.size;
    const steps = walk(document);
    const slice = (deadline) => {
      while (deadline.timeRemaining() > 4) {
        for (let i = 0; i < 100; i++) {
          if (!steps.next().done) continue;
          delay = videos.size > found || location.href !== lastUrl ? 4000 : Math.min(delay * 2, 60000);
          lastUrl = location.href;
          setTimeout(whenVisible, delay);
          return;
        }
      }
      requestIdleCallback(slice);
    };
    requestIdleCallback(slice);
  }
  function whenVisible() {
    if (!document.hidden) sweep();
    else document.addEventListener('visibilitychange', whenVisible, { once: true });
  }

  /** Every video right now, for scanning and matching. */
  function all() {
    document.querySelectorAll('video').forEach(add);
    for (const _ of walk(document));
    for (const v of videos) if (!v.isConnected) videos.delete(v);
    return [...videos];
  }

  const api = { videos, all, shadowOf, onAdd: null };
  window.__fhVideos = api;
  listen(document);
  whenVisible();
})();
