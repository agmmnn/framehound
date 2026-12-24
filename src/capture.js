// Injected into the video's frame. Exposes window.__framehound with
// probe / scan / seekTo / cancel. Runs in the extension's isolated world.
(() => {
  if (window.__framehound) return;

  const HASH_W = 9;
  const HASH_H = 8;

  let cancelled = false;

  function videos() {
    // watch.js shares this isolated world and also sees into shadow roots.
    return window.__fhVideos?.all() ?? [...document.querySelectorAll('video')];
  }

  function area(v) {
    const r = v.getBoundingClientRect();
    return Math.max(0, r.width) * Math.max(0, r.height);
  }

  function pickVideo(srcUrl) {
    const all = videos();
    if (srcUrl) {
      const hit = all.find((v) => v.currentSrc === srcUrl || v.src === srcUrl);
      if (hit) return hit;
    }
    const ready = all.filter((v) => v.readyState >= 1 && v.videoWidth > 0);
    const pool = ready.length ? ready : all;
    return pool.sort((a, b) => area(b) - area(a))[0] || null;
  }

  function probe(srcUrl) {
    const v = pickVideo(srcUrl);
    if (!v) return null;
    return {
      area: area(v),
      matched: !!srcUrl && (v.currentSrc === srcUrl || v.src === srcUrl),
      duration: Number.isFinite(v.duration) ? v.duration : null,
      width: v.videoWidth,
      height: v.videoHeight,
    };
  }

  function seek(v, t) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        v.removeEventListener('seeked', onSeeked);
        clearTimeout(timeout);
        resolve(ok);
      };
      const onSeeked = () => {
        // Wait until the seeked frame is actually presented when possible;
        // background tabs may never present, so keep a short fallback.
        if ('requestVideoFrameCallback' in v) {
          v.requestVideoFrameCallback(() => finish(true));
          setTimeout(() => finish(true), 350);
        } else {
          finish(true);
        }
      };
      const timeout = setTimeout(() => finish(false), 8000);
      v.addEventListener('seeked', onSeeked);
      v.currentTime = t;
    });
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  /** Draws the current video frame. Returns null if the canvas is tainted. */
  function grabFromVideo(v, maxWidth) {
    const scale = Math.min(1, maxWidth / v.videoWidth);
    const c = makeCanvas(Math.round(v.videoWidth * scale), Math.round(v.videoHeight * scale));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, c.width, c.height);
    try {
      ctx.getImageData(0, 0, 1, 1);
    } catch {
      return null; // SecurityError: cross-origin video without CORS
    }
    return c;
  }

  /** Fallback: screenshot of the visible tab cropped to the video box. */
  async function grabFromScreen(v, maxWidth) {
    if (window.top !== window) {
      throw new Error('Video iframe içinde ve CORS korumalı; ekran görüntüsü yedeği yalnızca ana sayfada çalışır.');
    }
    const r = v.getBoundingClientRect();
    const res = await chrome.runtime.sendMessage({
      type: 'fh:captureRect',
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      dpr: window.devicePixelRatio || 1,
      maxWidth,
    });
    if (res?.error) throw new Error(res.error);
    const img = new Image();
    img.src = res.dataUrl;
    await img.decode();
    const c = makeCanvas(img.naturalWidth, img.naturalHeight);
    c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0);
    return c;
  }

  /** dHash (64 bit) + luminance spread, used to drop blank/black frames. */
  function fingerprint(canvas) {
    const small = makeCanvas(HASH_W, HASH_H);
    const ctx = small.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0, HASH_W, HASH_H);
    const px = ctx.getImageData(0, 0, HASH_W, HASH_H).data;
    const gray = new Array(HASH_W * HASH_H);
    let sum = 0;
    for (let i = 0; i < gray.length; i++) {
      const g = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
      gray[i] = g;
      sum += g;
    }
    const mean = sum / gray.length;
    const spread = Math.sqrt(gray.reduce((a, g) => a + (g - mean) ** 2, 0) / gray.length);
    const bits = [];
    for (let y = 0; y < HASH_H; y++) {
      for (let x = 0; x < HASH_W - 1; x++) {
        bits.push(gray[y * HASH_W + x] < gray[y * HASH_W + x + 1] ? 1 : 0);
      }
    }
    return { bits, spread };
  }

  function hamming(a, b) {
    let d = 0;
    for (let i = 0; i < a.length; i++) d += a[i] !== b[i];
    return d;
  }

  function pickEvenly(list, n) {
    if (list.length <= n) return list;
    const out = [];
    for (let i = 0; i < n; i++) out.push(list[Math.round((i * (list.length - 1)) / (n - 1 || 1))]);
    return out;
  }

  function progress(scanId, data) {
    chrome.runtime.sendMessage({ type: 'fh:progress', scanId, ...data }).catch(() => {});
  }

  async function scan(opts) {
    const {
      scanId,
      srcUrl,
      samples = 120,
      minInterval = 0.5,
      maxFrames = 24,
      threshold = 12,
      maxWidth = 1280,
      onProgress, // only for direct (non-injected) calls, e.g. local files
    } = opts;
    cancelled = false;
    const report = onProgress ?? ((data) => progress(scanId, data));

    const v = pickVideo(srcUrl);
    if (!v) throw new Error('Sayfada video bulunamadı.');
    if (v.readyState < 1) {
      await new Promise((r) => {
        v.addEventListener('loadedmetadata', r, { once: true });
        setTimeout(r, 5000);
      });
    }
    if (!v.videoWidth) throw new Error('Video henüz yüklenmedi. Oynatmayı başlatıp tekrar deneyin.');

    const restore = { time: v.currentTime, paused: v.paused };
    const duration = Number.isFinite(v.duration) ? v.duration : null;
    v.pause();

    const seekable = v.seekable.length > 0 && v.seekable.end(v.seekable.length - 1) > 1;
    if (duration && !seekable) {
      throw new Error('Bu video atlanabilir değil (sunucu aralık isteklerini desteklemiyor). Yalnızca o anki kare alınabilir.');
    }

    let times;
    if (!duration) {
      times = [v.currentTime]; // live stream: current frame only
    } else {
      const n = Math.max(1, Math.min(samples, Math.floor(duration / minInterval)));
      times = Array.from({ length: n }, (_, i) => (duration * (i + 0.5)) / n);
    }

    let mode = 'canvas';
    const kept = [];
    try {
      for (let i = 0; i < times.length; i++) {
        if (cancelled) break;
        const t = times[i];
        if (times.length > 1) await seek(v, t);

        let canvas = mode === 'canvas' ? grabFromVideo(v, maxWidth) : null;
        if (!canvas) {
          if (mode === 'canvas') {
            mode = 'screen';
            v.scrollIntoView({ block: 'center', inline: 'center' });
            await new Promise((r) => setTimeout(r, 300));
          }
          canvas = await grabFromScreen(v, maxWidth);
        }

        const fp = fingerprint(canvas);
        const blank = fp.spread < 6;
        const minDist = kept.length ? Math.min(...kept.map((k) => hamming(k.bits, fp.bits))) : Infinity;
        if (!blank && minDist >= threshold) {
          const frame = {
            time: v.currentTime,
            dataUrl: canvas.toDataURL('image/jpeg', 0.88),
            width: canvas.width,
            height: canvas.height,
            bits: fp.bits,
          };
          kept.push(frame);
          report({ done: i + 1, total: times.length, mode, frame: { ...frame, bits: undefined } });
        } else {
          report({ done: i + 1, total: times.length, mode });
        }
      }
    } finally {
      if (times.length > 1) await seek(v, restore.time);
      if (!restore.paused) v.play().catch(() => {});
    }

    return {
      cancelled,
      mode,
      duration,
      videoWidth: v.videoWidth,
      videoHeight: v.videoHeight,
      sampled: times.length,
      frames: pickEvenly(kept, maxFrames).map(({ bits, ...f }) => f),
    };
  }

  /** The frame currently on screen, without seeking. */
  async function grabCurrent(srcUrl, maxWidth = 1920) {
    const v = pickVideo(srcUrl);
    if (!v) throw new Error('Sayfada video bulunamadı.');
    if (!v.videoWidth) throw new Error('Video henüz yüklenmedi.');
    let mode = 'canvas';
    let canvas = grabFromVideo(v, maxWidth);
    if (!canvas) {
      mode = 'screen';
      const r = v.getBoundingClientRect();
      if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) {
        v.scrollIntoView({ block: 'center', inline: 'center' });
        await new Promise((res) => setTimeout(res, 300));
      }
      canvas = await grabFromScreen(v, maxWidth);
    }
    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.92),
      time: Number.isFinite(v.duration) ? v.currentTime : null,
      width: canvas.width,
      height: canvas.height,
      mode,
    };
  }

  function seekTo(t, srcUrl) {
    const v = pickVideo(srcUrl);
    if (!v) return false;
    v.currentTime = t;
    v.scrollIntoView({ block: 'center' });
    return true;
  }

  window.__framehound = {
    probe,
    scan,
    grabCurrent,
    seekTo,
    cancel: () => {
      cancelled = true;
    },
  };
})();
