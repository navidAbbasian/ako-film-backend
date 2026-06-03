import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { join } from 'path';
import type { WtClient, WtTorrent, WtFile } from './webtorrent.types';

// Keep tsc (CommonJS) from rewriting this to require() — WebTorrent v3 is ESM.
const importDynamic = new Function('m', 'return import(m)') as (
  m: string,
) => Promise<{ default: new () => WtClient }>;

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
  private sweepTimer?: NodeJS.Timeout;

  private readonly dataPath: string;
  private readonly maxTorrents: number;
  private readonly idleMs: number;

  constructor(config: ConfigService) {
    this.dataPath = config.get<string>(
      'TORRENT_DATA_PATH',
      join(process.cwd(), 'data', 'torrents'),
    );
    this.maxTorrents = config.get<number>('TORRENT_MAX_ACTIVE', 4);
    this.idleMs =
      config.get<number>('TORRENT_IDLE_MINUTES', 20) * 60 * 1000;
  }

  async onModuleInit() {
    const { default: WebTorrent } = await importDynamic('webtorrent');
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

    this.enforceCapacity();

    return new Promise<WtTorrent>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Timed out fetching torrent metadata')),
        45_000,
      );
      try {
        const torrent = this.client.add(
          magnet,
          { path: this.dataPath },
          (ready) => {
            clearTimeout(timeout);
            this.managed.set(infoHash, {
              torrent: ready,
              lastAccess: Date.now(),
            });
            this.logger.log(
              `Torrent ready: ${ready.name} (${ready.files.length} files)`,
            );
            resolve(ready);
          },
        );
        torrent.on('error', (err) => {
          clearTimeout(timeout);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
      } catch (err) {
        clearTimeout(timeout);
        reject(err instanceof Error ? err : new Error(String(err)));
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
    if (
      fileIdx != null &&
      fileIdx >= 0 &&
      fileIdx < torrent.files.length
    ) {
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
