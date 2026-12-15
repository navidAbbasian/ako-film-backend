/**
 * Public trackers appended to every magnet. A mix of UDP (fast, most peers)
 * and HTTP/WSS ones, which still work on networks that filter UDP.
 */
export const TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker.dler.org:6969/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://open.tracker.cl:1337/announce',
  'udp://tracker.theoks.net:6969/announce',
  'udp://tracker.qu.ax:6969/announce',
  'udp://tracker-udp.gbitt.info:80/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'https://tracker.tamersunion.org:443/announce',
  'wss://tracker.openwebtorrent.com',
];

/** Build a magnet for an infohash with our tracker list (+ any extra). */
export function buildMagnet(
  infoHash: string,
  name?: string,
  extra: string[] = [],
): string {
  const trackers = [...new Set([...extra, ...TRACKERS])];
  return (
    `magnet:?xt=urn:btih:${infoHash}` +
    (name ? `&dn=${encodeURIComponent(name)}` : '') +
    trackers.map((t) => `&tr=${encodeURIComponent(t)}`).join('')
  );
}

/** Trackers already present in a magnet (tr= params). */
export function trackersFromMagnet(magnet: string): string[] {
  const q = magnet.split('?')[1] ?? '';
  return new URLSearchParams(q)
    .getAll('tr')
    .filter((t) => /^(udp|https?|wss?):\/\//.test(t));
}
