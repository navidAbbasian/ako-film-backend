/**
 * Minimal structural types for the parts of WebTorrent v3 we use.
 * (No maintained @types exist for v3, and it is ESM-only — we load it via a
 * dynamic import in the service.)
 */
export interface WtFile {
  name: string;
  length: number;
  downloaded: number;
  path: string;
  createReadStream(opts?: { start?: number; end?: number }): NodeJS.ReadableStream;
  select(): void;
  deselect(): void;
}

export interface WtTorrent {
  infoHash: string;
  name: string;
  length: number;
  downloaded: number;
  downloadSpeed: number;
  numPeers: number;
  progress: number;
  ready: boolean;
  files: WtFile[];
  destroy(
    opts?: { destroyStore?: boolean },
    cb?: () => void,
  ): void;
  on(event: string, handler: (...args: unknown[]) => void): void;
}

export interface WtClient {
  torrents: WtTorrent[];
  get(infoHash: string): WtTorrent | undefined | Promise<WtTorrent | undefined>;
  add(
    magnet: string,
    opts: { path: string },
    onReady: (torrent: WtTorrent) => void,
  ): WtTorrent;
  destroy(cb?: () => void): void;
  on(event: string, handler: (...args: unknown[]) => void): void;
}
