// Pages choose the URLs we fetch, so they must not be able to point the
// extension at the user's own machine or local network.

/** Same hosts as PRIVATE_URLS below, for a parsed (normalised) host name. */
export function isPrivateHost(host) {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (h.startsWith('[')) return !/^\[[23]/.test(h); // only global IPv6 is public
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128);
  }
  return !h.includes('.') || /\.(localhost|local|internal|lan|home|arpa)$/.test(h);
}

/** For declarativeNetRequest, which also sees every redirect (RE2 syntax). */
export const PRIVATE_URLS = [
  '^https?://(0|10|127|169\\.254|192\\.168|172\\.(1[6-9]|2[0-9]|3[01])|100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])|2[2-5][0-9])\\.[0-9.]+(:[0-9]+)?/',
  '^https?://([^/:.]+|[^/:]+\\.(localhost|local|internal|lan|home|arpa))\\.?(:[0-9]+)?/',
  '^https?://\\[[^23]',
];
