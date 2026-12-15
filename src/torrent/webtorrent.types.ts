/**
 * Minimal structural types for the parts of WebTorrent v3 we use.
 * (No maintained @types exist for v3, and it is ESM-only — we load it via a
 * dynamic import in the service.)
 */
export interface WtFile {
  name: string;
  length: number;
  downloaded: number;
  offset: number;
  path: string;
  _startPiece: number;
  _endPiece: number;
  createReadStream(opts?: {
    start?: number;
    end?: number;
  }): NodeJS.ReadableStream & { destroy(): void };
  select(priority?: number): void;
  deselect(): void;
}

export interface WtTorrent {
  infoHash: string;
  name: string;
  length: number;
  pieceLength: number;
  downloaded: number;
  downloadSpeed: number;
  uploadSpeed: number;
  numPeers: number;
  progress: number;
  ready: boolean;
  destroyed: boolean;
  files: WtFile[];
  select(start: number, end: number, priority?: number): void;
  deselect(start: number, end: number): void;
  critical(start: number, end: number): void;
  destroy(opts?: { destroyStore?: boolean }, cb?: () => void): void;
  on(event: string, handler: (...args: unknown[]) => void): void;
  once(event: string, handler: (...args: unknown[]) => void): void;
}

export interface WtAddOptions {
  path: string;
  deselect?: boolean;
  storeCacheSlots?: number;
  maxWebConns?: number;
}

export interface WtClient {
  torrents: WtTorrent[];
  get(infoHash: string): WtTorrent | undefined | Promise<WtTorrent | undefined>;
  add(magnet: string, opts: WtAddOptions): WtTorrent;
  destroy(cb?: () => void): void;
  on(event: string, handler: (...args: unknown[]) => void): void;
}
