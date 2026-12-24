// Full-page capture: scrolls the page one viewport at a time, screenshots
// each step and stitches the tiles into one image.

const MAX_SIDE = 32000; // Chrome's canvas limit is 32767 px per side
const MAX_AREA = 120e6; // keeps memory in check on wide, high-dpi pages

/**
 * @param tab the tab to capture; must stay the active tab in its window
 * @param capture () => Promise<ImageBitmap>, a throttled visible-tab screenshot
 * @param onProgress (fraction) => void
 * @returns {{ blob: Blob, truncated: boolean }}
 */
export async function captureFullPage(tab, capture, onProgress = () => {}) {
  const run = async (func, ...args) =>
    (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args }))[0].result;
  const assertActive = async () => {
    if (!(await chrome.tabs.get(tab.id)).active) throw new Error('Yakalama sırasında sekme değişti.');
  };

  try {
    const page = await run(preparePage);
    let canvas;
    let ctx;
    let scale; // output px per CSS px
    let height; // captured CSS height
    let y = 0;

    while (true) {
      const top = await run(scrollPage, y);
      await assertActive();
      const shot = await capture();
      await assertActive(); // the user may have switched while we were shooting
      const ratio = shot.width / page.viewportWidth; // dpr and zoom combined

      if (!canvas) {
        scale = Math.min(ratio, MAX_SIDE / page.height, Math.sqrt(MAX_AREA / (page.width * page.height)));
        scale = Math.max(scale, Math.min(1, ratio)); // stay readable; cut very long pages instead
        height = Math.min(page.height, MAX_SIDE / scale, MAX_AREA / (page.width * scale * scale));
        canvas = new OffscreenCanvas(Math.round(page.width * scale), Math.floor(height * scale));
        ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(
        shot,
        page.x * ratio, page.y * ratio, page.width * ratio, page.step * ratio,
        0, Math.round(top * scale), canvas.width, Math.ceil(page.step * scale),
      );
      shot.close();

      const bottom = top + page.step;
      onProgress(Math.min(1, bottom / height));
      // `top < y` means the page would not scroll any further.
      if (bottom >= height - 1 || top < y - 1) break;
      y = bottom;
    }
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    return { blob, truncated: height < page.height - 1 };
  } finally {
    await run(restorePage).catch(() => {});
  }
}

// ---------- the functions below run inside the page ----------

function preparePage() {
  const root = document.scrollingElement || document.documentElement;
  let scroller = root;
  // App-style pages scroll an inner element instead of the document.
  if (root.scrollHeight <= innerHeight + 1) {
    let best = innerWidth * innerHeight * 0.3;
    for (const el of document.querySelectorAll('body *')) {
      if (el.scrollHeight <= el.clientHeight + 1) continue;
      const area = el.clientWidth * el.clientHeight;
      if (area > best && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) {
        best = area;
        scroller = el;
      }
    }
  }

  const style = document.createElement('style');
  style.textContent =
    '*{scroll-behavior:auto!important;scroll-snap-type:none!important}' +
    'html{scrollbar-width:none!important}::-webkit-scrollbar{display:none!important}';
  document.documentElement.append(style);

  const changed = [];
  const setStyle = (el, prop, value) => {
    changed.push([el, prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    el.style.setProperty(prop, value, 'important');
  };
  window.__fhPage = { scroller, style, changed, setStyle, top: scroller.scrollTop, left: scroller.scrollLeft };

  // Sticky elements go back to their normal place instead of repeating.
  for (const el of document.querySelectorAll('body *')) {
    if (getComputedStyle(el).position !== 'sticky') continue;
    setStyle(el, 'position', 'relative');
    for (const side of ['top', 'right', 'bottom', 'left']) setStyle(el, side, 'auto');
  }

  scroller.scrollLeft = 0;
  const isRoot = scroller === root;
  const r = scroller.getBoundingClientRect();
  const x = isRoot ? 0 : Math.max(0, r.left + scroller.clientLeft);
  const y = isRoot ? 0 : Math.max(0, r.top + scroller.clientTop);
  return {
    x,
    y,
    width: isRoot ? innerWidth : Math.min(scroller.clientWidth, innerWidth - x),
    step: isRoot ? innerHeight : Math.min(scroller.clientHeight, innerHeight - y),
    height: Math.max(scroller.scrollHeight, isRoot ? innerHeight : 0),
    viewportWidth: innerWidth,
  };
}

async function scrollPage(y) {
  const { scroller, setStyle } = window.__fhPage;
  scroller.scrollTop = y;
  // Fixed bars would repeat on every tile: keep top ones on the first tile only.
  for (const el of document.querySelectorAll('body *')) {
    if (el.contains(scroller)) continue;
    const cs = getComputedStyle(el);
    if (cs.position !== 'fixed' || cs.visibility === 'hidden') continue;
    if (y > 0 || el.getBoundingClientRect().top > innerHeight / 2) setStyle(el, 'visibility', 'hidden');
  }
  // Give lazy images a moment, then wait for a paint.
  await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return scroller.scrollTop;
}

function restorePage() {
  const s = window.__fhPage;
  if (!s) return;
  for (const [el, prop, value, priority] of s.changed.reverse()) {
    if (value) el.style.setProperty(prop, value, priority);
    else el.style.removeProperty(prop);
  }
  s.scroller.scrollTop = s.top;
  s.scroller.scrollLeft = s.left;
  s.style.remove();
  delete window.__fhPage;
}
