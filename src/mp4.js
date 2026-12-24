// Just enough MP4 to learn a remote file's tracks and duration from its header.

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const typeAt = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

/** Lists the boxes in a buffer; a box cut off by the end has `partial` set. */
export function boxes(b, start = 0, end = b.length) {
  const out = [];
  const dv = view(b);
  for (let o = start; o + 8 <= end; ) {
    let size = dv.getUint32(o);
    let header = 8;
    if (size === 1) {
      if (o + 16 > end) break;
      size = Number(dv.getBigUint64(o + 8));
      header = 16;
    } else if (size === 0) size = end - o;
    if (size < header) break;
    out.push({ type: typeAt(b, o + 4), start: o, body: o + header, end: Math.min(o + size, end), size, partial: o + size > end });
    o += size;
  }
  return out;
}

const child = (b, box, type) => box && boxes(b, box.body, box.end).find((x) => x.type === type);
const path = (b, box, ...types) => types.reduce((cur, t) => child(b, cur, t), box);

/** timescale + duration of a full box (mvhd / mdhd). */
function times(b, box) {
  const dv = view(b);
  return b[box.body] === 1
    ? { scale: dv.getUint32(box.body + 20), duration: Number(dv.getBigUint64(box.body + 24)) }
    : { scale: dv.getUint32(box.body + 12), duration: dv.getUint32(box.body + 16) };
}

export function parseMoov(b, moov) {
  const kids = boxes(b, moov.body, moov.end);
  const mvhd = times(b, kids.find((x) => x.type === 'mvhd'));
  const mvex = kids.find((x) => x.type === 'mvex');
  const mehd = child(b, mvex, 'mehd');
  let units = mvhd.duration;
  if (!units && mehd) {
    units = b[mehd.body] === 1 ? Number(view(b).getBigUint64(mehd.body + 4)) : view(b).getUint32(mehd.body + 4);
  }
  const tracks = kids
    .filter((x) => x.type === 'trak')
    .map((trak) => {
      const mdia = child(b, trak, 'mdia');
      const tkhd = child(b, trak, 'tkhd');
      const stsd = path(b, mdia, 'minf', 'stbl', 'stsd');
      return {
        kind: typeAt(b, child(b, mdia, 'hdlr').body + 8), // 'vide' | 'soun' | ...
        width: view(b).getUint32(tkhd.end - 8) >>> 16,
        height: view(b).getUint32(tkhd.end - 4) >>> 16,
        encrypted: !!stsd && /^enc[va]$/.test(typeAt(b, stsd.body + 12)),
      };
    });
  return { tracks, duration: mvhd.scale ? units / mvhd.scale : 0 };
}

/** Total duration from a sidx box, used when moov says 0. */
export function sidxDuration(b, box) {
  const dv = view(b);
  const scale = dv.getUint32(box.body + 8);
  let o = box.body + (b[box.body] === 0 ? 20 : 28);
  let total = 0;
  for (let n = dv.getUint16(o + 2), i = 0; i < n; i++) {
    const at = o + 4 + i * 12 + 4;
    if (at + 4 > box.end) return 0;
    total += dv.getUint32(at);
  }
  return scale ? total / scale : 0;
}
