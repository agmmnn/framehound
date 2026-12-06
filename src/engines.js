// Reverse image search engines. None of these has a public API; the
// endpoints below are what each site's own upload form uses and may change.

export const ENGINES = {
  yandex: { label: 'Yandex', open: openYandex },
  lens: { label: 'Google Lens', open: openLens },
  bing: { label: 'Bing', open: openBing },
};

export const ENGINE_ORDER = ['yandex', 'lens', 'bing'];

/**
 * Yandex: upload via the JSON endpoint to get a cbir_id, then navigate with a
 * plain GET. The GET link is shareable and carries the user's own cookies
 * (region, family filter). Falls back to a form POST if Yandex answers with
 * a captcha or anything unexpected.
 */
async function openYandex(file) {
  const request = JSON.stringify({ blocks: [{ block: 'b-page_type_search-by-image__link' }] });
  try {
    const body = new FormData();
    body.append('upfile', file);
    const res = await fetch(
      `https://yandex.com/images/search?rpt=imageview&format=json&request=${encodeURIComponent(request)}`,
      { method: 'POST', body, credentials: 'include' },
    );
    const json = await res.json();
    const params = json?.blocks?.[0]?.params;
    if (params?.cbirId) {
      const url = new URL('https://yandex.com/images/search');
      url.searchParams.set('rpt', 'imageview');
      url.searchParams.set('cbir_id', params.cbirId);
      if (params.originalImageUrl) url.searchParams.set('url', params.originalImageUrl);
      location.replace(url.href);
      return;
    }
  } catch (err) {
    console.warn('[framehound] Yandex JSON upload failed, falling back to form', err);
  }
  postForm('https://yandex.com/images/search?rpt=imageview', { rpt: 'imageview' }, { upfile: file });
}

/** Google Lens: same multipart upload the lens.google.com page uses. */
async function openLens(file) {
  postForm(`https://lens.google.com/v3/upload?ep=ccm&s=&st=${Date.now()}`, {}, { encoded_image: file });
}

/** Bing Visual Search: expects the image as a base64 text field. */
async function openBing(file) {
  const base64 = await fileToBase64(file);
  postForm('https://www.bing.com/images/search?view=detailv2&iss=sbiupload&FORM=SBIHMP', { imageBin: base64 }, {});
}

function postForm(action, fields, files) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = action;
  form.enctype = 'multipart/form-data';
  form.hidden = true;
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  for (const [name, file] of Object.entries(files)) {
    const input = document.createElement('input');
    input.type = 'file';
    input.name = name;
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
}

async function fileToBase64(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function dataUrlToFile(dataUrl, name = 'frame.jpg') {
  const blob = await (await fetch(dataUrl)).blob();
  return new File([blob], name, { type: blob.type || 'image/jpeg' });
}
