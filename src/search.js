// One tab per (image, engine): uploads the image, then becomes the engine's
// results page. Image comes from ?img=<id> or ?scan=<id>&i=<n>.
import { ENGINES, dataUrlToFile } from './engines.js';
import { imageFromParams, formatTime } from './store.js';

const params = new URLSearchParams(location.search);
const statusEl = document.getElementById('status');

async function main() {
  const engine = ENGINES[params.get('e')];
  const image = await imageFromParams(params);
  if (!engine || !image) throw new Error('Görsel bulunamadı. Silinmiş olabilir.');

  document.getElementById('frame').src = image.dataUrl;
  const label = image.time != null ? formatTime(image.time) : 'görsel';
  document.title = `Framehound · ${engine.label} · ${label}`;
  statusEl.textContent = `${engine.label} için yükleniyor…`;

  const file = await dataUrlToFile(image.dataUrl, `framehound-${Date.now()}.jpg`);
  await engine.open(file);
}

main().catch((err) => {
  statusEl.textContent = err.message || String(err);
  statusEl.className = 'err';
});
