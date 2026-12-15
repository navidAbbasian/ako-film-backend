import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';
import { buildProxyAgent } from '../common/proxy-agent';
import { buildMagnet } from '../common/trackers';

const CACHE_TTL_SECONDS = 60 * 60; // 1h — seeders/availability drift over time

export interface StreamOption {
  title: string; // human filename
  quality: string; // 4K / 1080p / 720p / …
  qualityRank: number; // for sorting
  size: string | null;
  seeders: number | null;
  source: string | null; // YTS, EZTV, 1337x…
  infoHash: string;
  fileIdx: number | null;
  magnet: string;
  /** Video codec hint parsed from the name: h264 | hevc | av1 | unknown */
  videoCodec: 'h264' | 'hevc' | 'av1' | 'unknown';
  /** True when the browser can most likely play it without re-encoding. */
  browserFriendly: boolean;
  /** Release group (e.g. "YTS", "RARBG") — used to keep the same release across episodes. */
  releaseGroup: string | null;
}

interface TorrentioStream {
  name?: string;
  title?: string;
  infoHash?: string;
  fileIdx?: number;
  sources?: string[];
  behaviorHints?: { filename?: string };
}

@Injectable()
export class StreamsService {
  private readonly logger = new Logger(StreamsService.name);
  private readonly http: AxiosInstance;
  private readonly baseUrl: string;
  private readonly exclude4k: boolean;

  constructor(
    config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.baseUrl = config
      .get<string>('TORRENTIO_BASE_URL', 'https://torrentio.strem.fun')
      .replace(/\/$/, '');

    this.exclude4k =
      config.get<string>('STREAMS_EXCLUDE_4K', 'true') !== 'false';

    const proxyUrl = config.get<string>('TORRENT_PROXY_URL');
    const agent = buildProxyAgent(proxyUrl);
    if (proxyUrl) {
      this.logger.log(`Routing torrent requests through proxy: ${proxyUrl}`);
    }

    this.http = axios.create({
      timeout: 25000,
      httpAgent: agent,
      httpsAgent: agent,
      headers: {
        // Look like a normal client; some sources reject empty UAs.
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        Accept: 'application/json',
      },
    });
  }

  /**
   * @param mediaType 'movie' | 'tv'
   * @param imdbId    e.g. tt1375666
   * @param season    required for tv
   * @param episode   required for tv
   */
  async getStreams(
    mediaType: 'movie' | 'tv',
    imdbId: string,
    season?: number,
    episode?: number,
  ): Promise<StreamOption[]> {
    const torrentioType = mediaType === 'tv' ? 'series' : 'movie';
    const id =
      torrentioType === 'series'
        ? `${imdbId}:${season ?? 1}:${episode ?? 1}`
        : imdbId;

    const cacheKey = `streams:v3:${torrentioType}:${id}`;
    const cached = await this.redis.get(cacheKey).catch(() => null);
    if (cached) return JSON.parse(cached) as StreamOption[];

    const url = `${this.baseUrl}/stream/${torrentioType}/${id}.json`;
    let raw: TorrentioStream[];
    try {
      const { data } = await this.http.get<{ streams: TorrentioStream[] }>(url);
      raw = data.streams ?? [];
    } catch (err) {
      this.logger.error(
        `Stream lookup failed for ${url}: ${(err as Error).message}`,
      );
      // Upstream blocked/unreachable — return empty rather than 500 so the UI
      // can show a friendly "no streams" state.
      return [];
    }

    const options = raw
      .filter((s) => s.infoHash)
      .map((s) => this.normalize(s))
      // 4K and above: too heavy to stream/convert on demand for most users.
      .filter((s) => !(this.exclude4k && s.quality === '4K'))
      .sort(
        (a, b) =>
          b.qualityRank - a.qualityRank || (b.seeders ?? 0) - (a.seeders ?? 0),
      );

    await this.redis
      .set(cacheKey, JSON.stringify(options), 'EX', CACHE_TTL_SECONDS)
      .catch(() => undefined);

    return options;
  }

  private normalize(s: TorrentioStream): StreamOption {
    const name = s.name ?? '';
    const title = s.title ?? '';
    const infoHash = (s.infoHash ?? '').toLowerCase();

    const filename =
      s.behaviorHints?.filename ?? title.split('\n')[0] ?? infoHash;

    const quality = this.detectQuality(`${name} ${title}`);

    return {
      title: filename,
      quality: quality.label,
      qualityRank: quality.rank,
      size: this.extract(title, /💾\s*([\d.]+\s*[KMGT]i?B)/i),
      seeders: this.toInt(this.extract(title, /👤\s*(\d+)/)),
      source: this.extract(title, /⚙️\s*([^\n]+)/)?.trim() ?? null,
      infoHash,
      fileIdx: typeof s.fileIdx === 'number' ? s.fileIdx : null,
      magnet: buildMagnet(
        infoHash,
        filename,
        (s.sources ?? [])
          .filter((x) => x.startsWith('tracker:'))
          .map((x) => x.slice('tracker:'.length)),
      ),
      ...StreamsService.codecInfo(`${filename} ${title}`),
      releaseGroup: StreamsService.releaseGroup(filename),
    };
  }

  private detectQuality(text: string): { label: string; rank: number } {
    const t = text.toLowerCase();
    if (/(4320p|8k|2160p|4k|uhd|1440p)/.test(t))
      return { label: '4K', rank: 4 };
    if (/1080p/.test(t)) return { label: '1080p', rank: 3 };
    if (/720p/.test(t)) return { label: '720p', rank: 2 };
    if (/(480p|360p)/.test(t)) return { label: 'SD', rank: 1 };
    if (/(cam|ts|telesync)/.test(t)) return { label: 'CAM', rank: 0 };
    return { label: 'Other', rank: 0 };
  }

  private extract(text: string, re: RegExp): string | null {
    const m = text.match(re);
    return m ? m[1] : null;
  }

  private toInt(value: string | null): number | null {
    if (value == null) return null;
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : null;
  }

  /** Guess codecs from a release name (x265/HEVC, 10bit, DTS… need conversion). */
  static codecInfo(text: string): {
    videoCodec: StreamOption['videoCodec'];
    browserFriendly: boolean;
  } {
    const t = text.toLowerCase();
    const videoCodec: StreamOption['videoCodec'] = /(x265|h\.?265|hevc)/.test(t)
      ? 'hevc'
      : /\bav1\b/.test(t)
        ? 'av1'
        : /(x264|h\.?264|avc)/.test(t)
          ? 'h264'
          : 'unknown';
    const hardAudio = /(\bdts\b|truehd|atmos|\bac3\b|\bdd\+?5|ddp|eac3)/.test(
      t,
    );
    const tenBit = /10.?bit/.test(t);
    return {
      videoCodec,
      browserFriendly:
        (videoCodec === 'h264' || videoCodec === 'unknown') &&
        !tenBit &&
        !hardAudio,
    };
  }

  /** "Show.S01E02.1080p.WEB.h264-GROUP.mkv" → "group" */
  static releaseGroup(name: string): string | null {
    const base = name.replace(/\.(mkv|mp4|avi|m4v|webm|mov|ts)$/i, '');
    const m = /-([A-Za-z0-9]+)(?:\[[^\]]*\])?$/.exec(base);
    if (m) return m[1].toLowerCase();
    const b = /\[([A-Za-z0-9 .]+)\]$/.exec(base);
    return b ? b[1].toLowerCase() : null;
  }
}
