import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { join } from 'path';
import type { WtClient, WtTorrent, WtFile } from './webtorrent.types';

const VIDEO_EXT = /\.(mp4|mkv|webm|m4v|mov|avi)$/i;

interface Managed {
  torrent: WtTorrent;
  lastAccess: number;
}

@Injectable()
export class TorrentService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TorrentService.name);
  private client!: WtClient;
  private readonly managed = new Map<string, Managed>();
  private readonly pending = new Map<string, Promise<WtTorrent>>();
  private sweepTimer?: NodeJS.Timeout;
  private readonly metadataTimeoutMs =
    Number(process.env.TORRENT_METADATA_TIMEOUT_MS) || 45_000;

  private readonly dataPath: string;
  private readonly maxTorrents: number;
  private readonly idleMs: number;

  constructor(config: ConfigService) {
    this.dataPath =
      config.get<string>('TORRENT_DATA_PATH') ||
      join(process.cwd(), 'data', 'torrents');
    this.maxTorrents = Number(config.get('TORRENT_MAX_ACTIVE')) || 4;
    this.idleMs =
      (Number(config.get('TORRENT_IDLE_MINUTES')) || 20) * 60 * 1000;
  }

  async onModuleInit() {
    const { default: WebTorrent } = (await import('webtorrent')) as unknown as {
      default: new () => WtClient;
    };
    this.client = new WebTorrent();
    this.client.on('error', (err) =>
      this.logger.error(`WebTorrent client error: ${String(err)}`),
    );
    // Evict idle / overflow torrents periodically.
    this.sweepTimer = setInterval(() => this.sweep(), 60_000);
    this.logger.log(`Torrent engine ready (data: ${this.dataPath})`);
  }

  onModuleDestroy() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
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
        () => fail(new Error('Timed out fetching torrent metadata')),
        this.metadataTimeoutMs,
      );
      try {
        torrent = this.client.add(magnet, { path: this.dataPath }, (ready) => {
          clearTimeout(timeout);
          this.managed.set(infoHash, {
            torrent: ready,
            lastAccess: Date.now(),
          });
          this.logger.log(
            `Torrent ready: ${ready.name} (${ready.files.length} files)`,
          );
          resolve(ready);
        });
        torrent.on('error', fail);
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

  /** Largest video file, or the file at `fileIdx` when provided. */
  pickFile(torrent: WtTorrent, fileIdx?: number): WtFile | undefined {
    if (fileIdx != null && fileIdx >= 0 && fileIdx < torrent.files.length) {
      return torrent.files[fileIdx];
    }
    return torrent.files
      .filter((f) => VIDEO_EXT.test(f.name))
      .sort((a, b) => b.length - a.length)[0];
  }

  // ---- lifecycle ----

  private enforceCapacity() {
    if (this.managed.size < this.maxTorrents) return;
    // Drop the least-recently-used torrent to make room.
    const lru = [...this.managed.entries()].sort(
      (a, b) => a[1].lastAccess - b[1].lastAccess,
    )[0];
    if (lru) this.remove(lru[0]);
  }

  private sweep() {
    const now = Date.now();
    for (const [hash, m] of this.managed) {
      if (now - m.lastAccess > this.idleMs) this.remove(hash);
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
