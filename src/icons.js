// Line icons used by the extension's own pages: <svg class="i" data-i="name">.
const PATHS = {
  scan: '<path d="M4 8V6a2 2 0 0 1 2-2h2m8 0h2a2 2 0 0 1 2 2v2m0 8v2a2 2 0 0 1-2 2h-2m-8 0H6a2 2 0 0 1-2-2v-2M8 12h8"/>',
  frame: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="m10.5 9.5 4 2.5-4 2.5z"/>',
  file: '<path d="M4 7.5a2 2 0 0 1 2-2h3.5l2 2.5H18a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/>',
  region: '<path d="M5 9V6.5A1.5 1.5 0 0 1 6.5 5H9m6 0h2.5A1.5 1.5 0 0 1 19 6.5V9m0 6v2.5a1.5 1.5 0 0 1-1.5 1.5H15m-6 0H6.5A1.5 1.5 0 0 1 5 17.5V15"/>',
  page: '<rect x="5.5" y="3.5" width="13" height="17" rx="2.5"/><path d="M12 8v8m0 0 2.5-2.5M12 16l-2.5-2.5"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4.5v4h4M12 8v4.2l2.8 1.8"/>',
  gear: '<path d="M4 7h9m4 0h3M4 17h3m4 0h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  back: '<path d="m14.5 6-6 6 6 6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>',
  crop: '<path d="M7 3.5V15a2 2 0 0 0 2 2h11.5M3.5 7H15a2 2 0 0 1 2 2v11.5"/>',
  mirror: '<path d="M12 4v16M9 7v10H4zM15 7v10h5z"/>',
  copy: '<rect x="8.500" y="8.500" width="11" height="11" rx="2.500"/><path d="M15.500 5.500a2 2 0 0 0-2-2h-7a3 3 0 0 0-3 3v7a2 2 0 0 0 2 2"/>',
  download: '<path d="M12 4v11m0 0 4.500-4.500M12 15l-4.500-4.500M5 19.500h14"/>',
  close: '<path d="m6.500 6.500 11 11m0-11-11 11"/>',
  check: '<path d="m5.500 12.500 4.500 4.500 8.500-10"/>',
};

export const icon = (name) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`;

export function fillIcons(root = document) {
  for (const el of root.querySelectorAll('[data-i]')) el.outerHTML = icon(el.dataset.i);
}
