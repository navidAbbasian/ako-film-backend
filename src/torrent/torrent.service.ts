import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdirSync, readdirSync, rmSync, statfsSync } from 'fs';
import { join } from 'path';
import type { WtClient, WtTorrent, WtFile } from './webtorrent.types';
import { TRACKERS, trackersFromMagnet } from '../common/trackers';

const VIDEO_EXT = /\.(mp4|mkv|webm|m4v|mov|avi|ts|wmv)$/i;

// Read-ahead window marked "critical" in front of the playback position, so a
// fast peer can take over a piece from a slow one instead of the player
// stalling on the slowest peer. Scales with the current download speed.
const BASE_READ_AHEAD = 20 * 1024 * 1024;
const MAX_READ_AHEAD = 48 * 1024 * 1024;
const MIN_CRITICAL_PIECES = 4;

interface Managed {
  torrent: WtTorrent;
  lastAccess: number;
  /** Open HTTP readers — a torrent being watched is never evicted. */
  readers: number;
}

@Injectable()
export class TorrentService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TorrentService.name);
  private client!: WtClient;
  private readonly managed = new Map<string, Managed>();
  private readonly pending = new Map<string, Promise<WtTorrent>>();
  private timers: NodeJS.Timeout[] = [];
  private readonly metadataTimeoutMs =
    Number(process.env.TORRENT_METADATA_TIMEOUT_MS) || 60_000;

  private readonly dataPath: string;
  private readonly maxTorrents: number;
  private readonly idleMs: number;
  private readonly minFreeBytes: number;
  private readonly maxConns: number;
  private readonly uploadLimitKb: number;
  private readonly torrentPort: number;
  /** Disk is nearly full: stop prefetching whole files, keep only what's read. */
  lowDisk = false;

  constructor(config: ConfigService) {
    this.dataPath =
      config.get<string>('TORRENT_DATA_PATH') ||
      join(process.cwd(), 'data', 'torrents');
    this.maxTorrents = Number(config.get('TORRENT_MAX_ACTIVE')) || 10;
    this.idleMs =
      (Number(config.get('TORRENT_IDLE_MINUTES')) || 20) * 60 * 1000;
    this.minFreeBytes =
      (Number(config.get('TORRENT_MIN_FREE_GB')) || 5) * 1024 ** 3;
    this.maxConns = Number(config.get('TORRENT_MAX_CONNS')) || 150;
    this.uploadLimitKb = Number(config.get('TORRENT_UPLOAD_LIMIT_KB') ?? -1);
    this.torrentPort = Number(config.get('TORRENT_PORT')) || 0;
  }

  async onModuleInit() {
    const { default: WebTorrent } = (await import('webtorrent')) as unknown as {
      default: new (opts: Record<string, unknown>) => WtClient;
    };
    // Leftovers from a previous run are orphaned (we don't resume them).
    // Only infohash-named folders are removed, never anything else in there.
    mkdirSync(this.dataPath, { recursive: true });
    for (const name of readdirSync(this.dataPath)) {
      if (/^[0-9a-f]{40}$/.test(name)) {
        rmSync(join(this.dataPath, name), { recursive: true, force: true });
      }
    }

    this.client = new WebTorrent({
      maxConns: this.maxConns,
      ...(this.torrentPort
        ? // TCP + uTP (UDP) use torrentPort; DHT needs its own UDP port.
          { torrentPort: this.torrentPort, dhtPort: this.torrentPort + 1 }
        : {}),
      uploadLimit:
        Number.isFinite(this.uploadLimitKb) && this.uploadLimitKb >= 0
          ? this.uploadLimitKb * 1024
          : -1,
    });
    this.client.on('error', (err) =>
      this.logger.error(`WebTorrent client error: ${String(err)}`),
    );
    this.timers.push(
      setInterval(() => this.sweep(), 60_000),
      setInterval(() => this.checkDisk(), 20_000),
    );
    this.timers.forEach((t) => t.unref());
    this.logger.log(`Torrent engine ready (data: ${this.dataPath})`);
  }

  onModuleDestroy() {
    this.timers.forEach((t) => clearInterval(t));
    this.client?.destroy();
  }

  static infoHashFromMagnet(magnet: string): string | null {
    const m = magnet.match(/btih:([0-9a-fA-F]{40}|[a-zA-Z2-7]{32})/);
    return m ? m[1].toLowerCase() : null;
  }

  /** Add the torrent (or return the existing one) and resolve once metadata is ready. */
  async getOrAdd(magnet: string): Promise<WtTorrent> {
    const infoHash = TorrentService.infoHashFromMagnet(magnet);
    if (!infoHash) throw new Error('Invalid magnet (no infohash)');

    const existing = this.managed.get(infoHash);
    if (existing) {
      existing.lastAccess = Date.now();
      return existing.torrent;
    }

    // Concurrent requests for the same torrent share one in-flight add.
    const inflight = this.pending.get(infoHash);
    if (inflight) return inflight;

    this.enforceCapacity();
    const promise = this.add(infoHash, magnet).finally(() =>
      this.pending.delete(infoHash),
    );
    this.pending.set(infoHash, promise);
    return promise;
  }

  private add(infoHash: string, magnet: string): Promise<WtTorrent> {
    // Always announce to our full tracker list, plus whatever the source had.
    const trackers = [...new Set([...trackersFromMagnet(magnet), ...TRACKERS])];
    const fullMagnet =
      `magnet:?xt=urn:btih:${infoHash}` +
      trackers.map((t) => `&tr=${encodeURIComponent(t)}`).join('');

    return new Promise<WtTorrent>((resolve, reject) => {
      let torrent: WtTorrent | undefined;
      // Failing must also tear the torrent down, otherwise it lingers in the
      // client and every retry hits "duplicate torrent".
      const fail = (err: unknown) => {
        clearTimeout(timeout);
        torrent?.destroy({ destroyStore: true });
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const timeout = setTimeout(
        () =>
          fail(
            new Error('No peers found for this torrent. Try another source.'),
          ),
        this.metadataTimeoutMs,
      );
      try {
        torrent = this.client.add(fullMagnet, {
          path: join(this.dataPath, infoHash),
          // Download nothing until a file is actually requested.
          deselect: true,
          storeCacheSlots: 8,
          maxWebConns: 4,
        });
        torrent.once('ready', () => {
          clearTimeout(timeout);
          this.managed.set(infoHash, {
            torrent: torrent!,
            lastAccess: Date.now(),
            readers: 0,
          });
          this.logger.log(
            `Torrent ready: ${torrent!.name} (${torrent!.files.length} files)`,
          );
          resolve(torrent!);
        });
        torrent.once('error', fail);
      } catch (err) {
        fail(err);
      }
    });
  }

  touch(infoHash: string) {
    const m = this.managed.get(infoHash.toLowerCase());
    if (m) m.lastAccess = Date.now();
  }

  getTorrent(infoHash: string): WtTorrent | undefined {
    return this.managed.get(infoHash.toLowerCase())?.torrent;
  }

  /**
   * The file to play: `fileIdx` if given; else, for a series, the file whose
   * name matches SxxEyy (season packs); else the largest video file.
   */
  pickFile(
    torrent: WtTorrent,
    fileIdx?: number,
    season?: number,
    episode?: number,
  ): WtFile | undefined {
    if (fileIdx != null && fileIdx >= 0 && fileIdx < torrent.files.length) {
      return torrent.files[fileIdx];
    }
    return TorrentService.pickByName(torrent.files, season, episode);
  }

  static pickByName<T extends { name: string; length: number }>(
    files: T[],
    season?: number,
    episode?: number,
  ): T | undefined {
    const videos = files.filter(
      (f) => VIDEO_EXT.test(f.name) && !/\bsample\b/i.test(f.name),
    );
    if (season && episode) {
      const patterns = [
        new RegExp(`s0*${season}[ ._-]*e0*${episode}(?!\\d)`, 'i'),
        new RegExp(`(?<!\\d)0*${season}x0*${episode}(?!\\d)`, 'i'),
      ];
      for (const re of patterns) {
        const m = videos.find((f) => re.test(f.name));
        if (m) return m;
      }
    }
    return [...videos].sort((a, b) => b.length - a.length)[0];
  }

  /**
   * Byte-range reader that keeps the pieces just ahead of the reader marked
   * critical, and the whole file selected (unless disk is low).
   */
  createReader(
    torrent: WtTorrent,
    file: WtFile,
    start: number,
    end: number,
  ): NodeJS.ReadableStream & { destroy(): void } {
    const rec = this.managed.get(torrent.infoHash);
    if (rec) rec.readers++;
    if (!this.lowDisk) file.select();

    const stream = file.createReadStream({ start, end });
    const pieceLen = torrent.pieceLength;
    const lastPiece = Math.floor((file.offset + end) / pieceLen);
    let pos = start;
    let criticalFrom = -1;
    let winStart = -1;
    let winEnd = -1;

    const markCritical = (force = false) => {
      if (torrent.destroyed) return;
      const piece = Math.min(
        lastPiece,
        Math.floor((file.offset + pos) / pieceLen),
      );
      if (!force && piece === criticalFrom) return;
      criticalFrom = piece;
      const targetBytes = Math.min(
        MAX_READ_AHEAD,
        Math.max(BASE_READ_AHEAD, Math.round(torrent.downloadSpeed * 8)),
      );
      const ahead = Math.max(
        MIN_CRITICAL_PIECES,
        Math.ceil(targetBytes / pieceLen),
      );
      torrent.critical(piece, Math.min(piece + ahead, lastPiece));
      if (this.lowDisk) {
        // Only keep a sliding window selected instead of the whole file.
        const nextEnd = Math.min(file._endPiece, piece + ahead * 2);
        if (winStart !== -1) torrent.deselect(winStart, winEnd);
        winStart = piece;
        winEnd = nextEnd;
        torrent.select(winStart, winEnd, 1);
      }
    };
    markCritical(true);
    const keepAlive = setInterval(() => {
      if (rec) rec.lastAccess = Date.now();
      markCritical(true);
    }, 5000);
    stream.on('data', (chunk: Buffer) => {
      pos += chunk.length;
      markCritical(false);
    });

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(keepAlive);
      if (rec) {
        rec.readers = Math.max(0, rec.readers - 1);
        rec.lastAccess = Date.now();
      }
      if (winStart !== -1 && !torrent.destroyed) {
        try {
          torrent.deselect(winStart, winEnd);
        } catch {
          /* torrent gone */
        }
      }
    };
    stream.on('close', cleanup);
    stream.on('end', cleanup);
    stream.on('error', cleanup);
    return stream;
  }

  stats() {
    return {
      active: this.managed.size,
      maxActive: this.maxTorrents,
      lowDisk: this.lowDisk,
      freeBytes: this.freeDisk(),
      torrents: [...this.managed.values()].map((m) => ({
        infoHash: m.torrent.infoHash,
        name: m.torrent.name,
        readers: m.readers,
        peers: m.torrent.numPeers,
        downloadSpeed: Math.round(m.torrent.downloadSpeed),
        uploadSpeed: Math.round(m.torrent.uploadSpeed),
        progress: m.torrent.progress,
        idleSeconds: Math.round((Date.now() - m.lastAccess) / 1000),
      })),
    };
  }

  // ---- lifecycle ----

  private enforceCapacity() {
    while (this.managed.size >= this.maxTorrents) {
      // Drop the least-recently-used torrent nobody is reading right now;
      // if all are being watched, drop the LRU anyway (capacity is a hard cap).
      const entries = [...this.managed.entries()].sort(
        (a, b) => a[1].lastAccess - b[1].lastAccess,
      );
      const victim = entries.find(([, m]) => m.readers === 0) ?? entries[0];
      if (!victim) return;
      this.remove(victim[0]);
    }
  }

  private sweep() {
    const now = Date.now();
    for (const [hash, m] of this.managed) {
      if (m.readers === 0 && now - m.lastAccess > this.idleMs) {
        this.remove(hash);
      }
    }
  }

  private freeDisk(): number {
    try {
      const s = statfsSync(this.dataPath);
      return s.bavail * s.bsize;
    } catch {
      return Infinity;
    }
  }

  private checkDisk() {
    const was = this.lowDisk;
    this.lowDisk = this.freeDisk() < this.minFreeBytes;
    if (this.lowDisk && !was) {
      this.logger.warn('Low disk space: switching to windowed downloading');
      for (const { torrent } of this.managed.values()) {
        torrent.files.forEach((f) => f.deselect());
      }
      // Free the most space quickly: drop idle torrents now.
      for (const [hash, m] of this.managed)
        if (m.readers === 0) this.remove(hash);
    }
  }

  private remove(infoHash: string) {
    const m = this.managed.get(infoHash);
    if (!m) return;
    this.managed.delete(infoHash);
    // Destroy and delete the downloaded data to free disk.
    m.torrent.destroy({ destroyStore: true }, () =>
      this.logger.log(`Evicted torrent ${infoHash}`),
    );
  }
}
