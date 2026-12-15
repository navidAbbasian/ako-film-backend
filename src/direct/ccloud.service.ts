import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { createHash } from 'crypto';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';
import { buildProxyAgent } from '../common/proxy-agent';
import type { Agent } from 'http';

/**
 * CCloud: a third-party Persian catalogue of plain HTTP video files
 * (Persian-dubbed or soft-subbed). Not ours: it can disappear any time, it
 * expects its own app's client, and its file hosts only answer Iranian
 * networks. So it is opt-in (CCLOUD_ENABLED=true) and every failure simply
 * yields an empty list.
 */
const DEFAULT_HOSTS = [
  'https://server-hi-speed-iran.info',
  'https://hostinnegar.com',
  'https://windowsdiba.info',
];
const QUALITY_ORDER = ['4K', '1080p', '720p', 'SD'];

export interface DirectSource {
  id: string;
  provider: 'ccloud';
  /** 'dub' = Persian dubbed, 'sub' = Persian soft-subbed, '' = unknown */
  kind: 'dub' | 'sub' | '';
  quality: string;
  label: string;
  fileName: string;
  url: string;
  /** Browser can play it natively (MP4); MKV needs an external player. */
  playable: boolean;
}

interface Poster {
  id: number;
  title: string;
  year?: string | number;
  type?: string;
  sources?: { url?: string; quality?: string }[];
}

interface SeasonPool {
  title: string;
  episodes?: {
    title: string;
    sources?: { url?: string; quality?: string }[];
  }[];
}

// Tatweel, Arabic diacritics and ZWNJ are dropped; everything that isn't a
// letter/digit becomes a space. (Built from strings so tooling can't mangle
// the escapes into invisible literal characters.)
// eslint-disable-next-line no-misleading-character-class -- ranges of combining marks on purpose
const STRIP = new RegExp('[\\u0640\\u064b-\\u065f\\u200c]', 'g');
const NON_WORD = new RegExp('[^0-9a-z\\u00c0-\\uffff]+', 'g');
const norm = (s: unknown) =>
  (typeof s === 'string' || typeof s === 'number' ? String(s) : '')
    .toLowerCase()
    .replace(STRIP, '')
    .replace(NON_WORD, ' ')
    .trim();

const scoreTitle = (got: string, want: string) => {
  if (!got || !want) return 0;
  if (got === want) return 100;
  if (got.startsWith(want) || want.startsWith(got)) return 70;
  if (got.includes(want) || want.includes(got)) return 45;
  return 0;
};

const QUALITY: [RegExp, string][] = [
  [/2160|4k|uhd/i, '4K'],
  [/1080/, '1080p'],
  [/720/, '720p'],
  [/480|360/, 'SD'],
];
const qualityOf = (t: string) =>
  QUALITY.find(([re]) => re.test(t))?.[1] ?? 'SD';
const kindOf = (t: string): DirectSource['kind'] =>
  /دوبله|dubbed|\bdub\b/i.test(t)
    ? 'dub'
    : /زیرنویس|soft-?sub|subbed|\bsub\b/i.test(t)
      ? 'sub'
      : '';

const SEASON_WORDS = Object.entries({
  اول: 1,
  دوم: 2,
  سوم: 3,
  چهارم: 4,
  پنجم: 5,
  ششم: 6,
  هفتم: 7,
  هشتم: 8,
  نهم: 9,
  دهم: 10,
  یازدهم: 11,
  دوازدهم: 12,
}).sort((a, b) => b[0].length - a[0].length);

function seasonNumber(title: string): number {
  for (const [word, n] of SEASON_WORDS) if (title.includes(word)) return n;
  const m = /فصل\s*(\d+)/.exec(title) ?? /season\s*(\d+)/i.exec(title);
  return m ? Number(m[1]) : 0;
}

function fileName(url: string): string {
  const tail = url.split('/').pop()?.split('?')[0] ?? '';
  try {
    return decodeURIComponent(tail);
  } catch {
    return tail;
  }
}

@Injectable()
export class CcloudService {
  private readonly logger = new Logger(CcloudService.name);
  readonly enabled: boolean;
  private readonly hosts: string[];
  private readonly apiKey: string;
  /** Optional proxy inside Iran (when this server is abroad). */
  readonly proxyUrl: string;
  private readonly agent?: Agent;

  constructor(
    config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.enabled = config.get<string>('CCLOUD_ENABLED') === 'true';
    this.hosts = (config.get<string>('CCLOUD_HOSTS') ?? DEFAULT_HOSTS.join(','))
      .split(',')
      .map((h) => h.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    this.apiKey =
      config.get<string>('CCLOUD_API_KEY') ?? '4F5A9C3D9A86FA54EACEDDD635185';
    this.proxyUrl = config.get<string>('CCLOUD_PROXY_URL') ?? '';
    this.agent = buildProxyAgent(this.proxyUrl || undefined);
  }

  /** Upstream file URL for a source id we handed out (null if unknown). */
  async urlFor(id: string): Promise<{ url: string; fileName: string } | null> {
    if (!/^[0-9a-f]{16}$/.test(id)) return null;
    const raw = await this.redis.get(`direct:src:${id}`).catch(() => null);
    return raw ? (JSON.parse(raw) as { url: string; fileName: string }) : null;
  }

  get httpAgent(): Agent | undefined {
    return this.agent;
  }

  async sources(q: {
    type: 'movie' | 'tv';
    title: string;
    year?: number;
    season?: number;
    episode?: number;
  }): Promise<DirectSource[]> {
    if (!this.enabled || !q.title) return [];
    const key = `ccloud:${q.type}:${norm(q.title)}:${q.year ?? ''}:${q.season ?? ''}:${q.episode ?? ''}`;
    const cached = await this.redis.get(key).catch(() => null);
    if (cached) return JSON.parse(cached) as DirectSource[];

    let out: DirectSource[] = [];
    try {
      out = await this.lookup(q);
    } catch (err) {
      this.logger.warn(`CCloud unavailable: ${(err as Error).message}`);
    }
    await this.redis
      .set(key, JSON.stringify(out), 'EX', out.length ? 1800 : 300)
      .catch(() => undefined);
    // Only URLs CCloud gave us can be played/proxied later (no open proxy).
    for (const s of out) {
      await this.redis
        .set(
          `direct:src:${s.id}`,
          JSON.stringify({ url: s.url, fileName: s.fileName }),
          'EX',
          86400,
        )
        .catch(() => undefined);
    }
    return out;
  }

  private async lookup(q: {
    type: 'movie' | 'tv';
    title: string;
    year?: number;
    season?: number;
    episode?: number;
  }): Promise<DirectSource[]> {
    const posters =
      (
        await this.request<{ posters?: Poster[] }>(
          `/api/search/${encodeURIComponent(q.title)}/${this.apiKey}/`,
        )
      ).posters ?? [];
    const wantType = q.type === 'tv' ? 'serie' : 'movie';
    const want = norm(q.title);
    const ranked = posters
      .map((p) => {
        let score =
          (p.type === wantType ? 40 : 0) + scoreTitle(norm(p.title), want);
        const y = Number(p.year) || 0;
        if (q.year && y)
          score += y === q.year ? 25 : Math.abs(y - q.year) <= 1 ? 10 : -15;
        return { p, score };
      })
      .filter((x) => x.score >= 40)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.p)
      .slice(0, 5);

    const rows: DirectSource[] = [];
    for (const poster of ranked) {
      let files = poster.sources ?? [];
      if (wantType === 'serie') {
        const re = new RegExp(
          `s0?${q.season}[ ._-]*e0?${q.episode}(?!\\d)`,
          'i',
        );
        files = files.filter((s) => re.test(fileName(String(s.url ?? ''))));
        if (!files.length)
          files = await this.seasonFiles(
            poster.id,
            q.season ?? 1,
            q.episode ?? 1,
          );
      }
      for (const f of files) {
        const url = String(f.url ?? '');
        // "00MB دانلود 720دوبله عادی 720p" → "720 دوبله عادی"
        const label = String(f.quality ?? '')
          .replace(/\d+\s*MB/gi, '')
          .replace(/دانلود/g, '')
          .replace(/\b(\d{3,4})p?\b(?=.*\b\d{3,4}p\b)/g, '$1')
          .replace(/\s\d{3,4}p\s*$/i, '')
          .replace(/(\d)(?=[\u0600-\u06FF])/g, '$1 ')
          .replace(/\s+/g, ' ')
          .trim();
        if (
          !/^https?:\/\//i.test(url) ||
          /تیزر|trailer|\/tizer/i.test(`${label} ${url}`)
        )
          continue;
        const file = fileName(url);
        rows.push({
          id: createHash('sha1').update(url).digest('hex').slice(0, 16),
          provider: 'ccloud',
          kind: kindOf(label) || kindOf(file),
          // The file name is more reliable than CCloud's free-text label.
          quality: /(2160|1080|720|480|360)p?/i.test(file)
            ? qualityOf(file)
            : qualityOf(label),
          label: label || file,
          fileName: file,
          url,
          playable: true, // served through /api/direct/:id/* (probe → raw | live)
        });
      }
      if (rows.length) break;
    }
    const seen = new Set<string>();
    return rows
      .filter((r) => !seen.has(r.url) && seen.add(r.url))
      .sort(
        (a, b) =>
          QUALITY_ORDER.indexOf(a.quality) - QUALITY_ORDER.indexOf(b.quality) ||
          Number(b.kind === 'dub') - Number(a.kind === 'dub'),
      )
      .slice(0, 16);
  }

  private async seasonFiles(seriesId: number, season: number, episode: number) {
    const pools = await this.request<SeasonPool[]>(
      `/api/season/by/serie/${Number(seriesId) || 0}/${this.apiKey}/`,
    ).catch(() => [] as SeasonPool[]);
    for (const pool of pools.filter(
      (s) => seasonNumber(String(s.title)) === season,
    )) {
      const ep = (pool.episodes ?? []).find((e, i) => {
        const n = Number(/\d+/.exec(String(e.title))?.[0]) || i + 1;
        return n === episode;
      });
      if (ep?.sources?.length) {
        const label = String(pool.title).replace(/فصل\s+\S+\s*/, '');
        return ep.sources.map((s) => ({ ...s, quality: s.quality || label }));
      }
    }
    return [];
  }

  /** Mirrors are equivalent: ask all, take the first parseable answer. */
  private async request<T>(path: string): Promise<T> {
    return Promise.any(
      this.hosts.map(async (host) => {
        const { data } = await axios.get<string>(host + path, {
          timeout: 8000,
          httpAgent: this.agent,
          httpsAgent: this.agent,
          responseType: 'text',
          headers: { 'User-Agent': 'okhttp/4.12.0' },
        });
        return JSON.parse(data) as T;
      }),
    ).catch((e: AggregateError) => {
      throw (e.errors?.[0] as Error) ?? new Error('CCloud unreachable');
    });
  }
}
