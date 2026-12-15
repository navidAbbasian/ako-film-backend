import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import { createHash } from 'crypto';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';
import { matchScore, parseBuffer, type Cue } from './subtitle-parse';

/** ISO 639-1 → names each provider uses. */
const LANGS: Record<string, { iso3: string[]; subdl: string }> = {
  fa: { iso3: ['per', 'fas', 'fa'], subdl: 'FA' },
  en: { iso3: ['eng', 'en'], subdl: 'EN' },
  ar: { iso3: ['ara', 'ar'], subdl: 'AR' },
  tr: { iso3: ['tur', 'tr'], subdl: 'TR' },
};

export interface SubtitleOption {
  id: string;
  provider: string;
  lang: string;
  label: string;
  match: number;
  downloads: number;
}

interface Entry {
  url: string;
  lang: string;
  hint?: string;
  season?: number;
  episode?: number;
}

const REF_TTL = 7 * 24 * 3600;
const SEARCH_TTL = 6 * 3600;

@Injectable()
export class SubtitlesService {
  private readonly logger = new Logger(SubtitlesService.name);
  private readonly http: AxiosInstance;
  private readonly addons: string[];
  private readonly subdlKey: string;

  constructor(
    config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.http = axios.create({
      timeout: 20000,
      headers: { 'User-Agent': 'AkoFilm/1.0' },
    });
    this.addons = (
      config.get<string>('SUBTITLE_ADDONS') ??
      'https://opensubtitles-v3.strem.io'
    )
      .split(',')
      .map((s) =>
        s
          .trim()
          .replace(/\/manifest\.json$/i, '')
          .replace(/\/+$/, ''),
      )
      .filter(Boolean);
    this.subdlKey = config.get<string>('SUBDL_API_KEY') ?? '';
  }

  async search(q: {
    type: 'movie' | 'series';
    imdbId: string;
    season?: number;
    episode?: number;
    langs: string[];
    release?: string;
  }): Promise<{ subtitles: SubtitleOption[]; errors: string[] }> {
    const langs = q.langs.filter((l) => LANGS[l]);
    if (!langs.length) langs.push('fa');
    const id =
      q.type === 'series'
        ? `${q.imdbId}:${q.season ?? 1}:${q.episode ?? 1}`
        : q.imdbId;
    const cacheKey = `subs:search:${q.type}:${id}:${langs.join(',')}`;

    let found: (SubtitleOption & { file?: string })[] | null = null;
    let errors: string[] = [];
    const cached = await this.redis.get(cacheKey).catch(() => null);
    if (cached) {
      found = JSON.parse(cached) as SubtitleOption[];
    } else {
      const jobs: [string, Promise<(SubtitleOption & { file?: string })[]>][] =
        [
          ...this.addons.map(
            (a) =>
              [a, this.fromAddon(a, q.type, id, langs, q)] as [
                string,
                Promise<SubtitleOption[]>,
              ],
          ),
          // One SubDL call per language so English doesn't crowd out Farsi.
          ...langs.map(
            (l) =>
              [`SubDL ${l}`, this.fromSubdl(q, [l])] as [
                string,
                Promise<SubtitleOption[]>,
              ],
          ),
        ];
      const settled = await Promise.allSettled(jobs.map((j) => j[1]));
      found = [];
      settled.forEach((r, i) =>
        r.status === 'fulfilled'
          ? found!.push(...r.value)
          : errors.push(`${jobs[i][0]}: ${(r.reason as Error).message}`),
      );
      if (errors.length)
        this.logger.warn(`subtitle errors: ${errors.join('; ')}`);
      if (found.length) {
        await this.redis
          .set(cacheKey, JSON.stringify(found), 'EX', SEARCH_TTL)
          .catch(() => undefined);
      }
    }

    // Requested language order, then closest release match, then popularity.
    const subtitles = found
      .map(({ file, ...s }) => ({
        ...s,
        match: Math.max(
          matchScore(s.label, q.release),
          matchScore(file, q.release),
        ),
      }))
      .sort(
        (a, b) =>
          langs.indexOf(a.lang) - langs.indexOf(b.lang) ||
          b.match - a.match ||
          b.downloads - a.downloads,
      );
    errors = errors.map((e) => e.replace(/api_key=[^&\s]+/g, 'api_key=***'));
    return { subtitles, errors };
  }

  /** Download (once), decode, parse; cached in Redis. */
  async cues(id: string): Promise<Cue[]> {
    const cueKey = `subs:cues:${id}`;
    const cached = await this.redis.get(cueKey).catch(() => null);
    if (cached) return JSON.parse(cached) as Cue[];

    const raw = await this.redis.get(`subs:ref:${id}`).catch(() => null);
    if (!raw) throw new Error('Unknown subtitle (search again)');
    const entry = JSON.parse(raw) as Entry;
    const { data } = await this.http.get<ArrayBuffer>(entry.url, {
      responseType: 'arraybuffer',
      maxContentLength: 10 * 1024 * 1024,
    });
    const cues = parseBuffer(Buffer.from(data), entry.lang, entry);
    await this.redis
      .set(cueKey, JSON.stringify(cues), 'EX', REF_TTL)
      .catch(() => undefined);
    return cues;
  }

  /**
   * Only URLs a provider returned get an id, so the download endpoint can't
   * be abused as an open proxy.
   */
  private async register(entry: Entry): Promise<string> {
    const id = createHash('sha1').update(entry.url).digest('hex').slice(0, 20);
    await this.redis
      .set(`subs:ref:${id}`, JSON.stringify(entry), 'EX', REF_TTL)
      .catch(() => undefined);
    return id;
  }

  private async fromAddon(
    base: string,
    type: string,
    id: string,
    langs: string[],
    q: { season?: number; episode?: number },
  ): Promise<(SubtitleOption & { file?: string })[]> {
    const { data } = await this.http.get<{ subtitles?: AddonSub[] }>(
      `${base}/subtitles/${type}/${encodeURIComponent(id)}.json`,
    );
    const host = new URL(base).host.replace(/^www\./, '');
    const provider = host.includes('opensubtitles') ? 'OpenSubtitles' : host;
    const out: (SubtitleOption & { file?: string })[] = [];
    for (const s of data.subtitles ?? []) {
      const lang = langs.find((k) =>
        LANGS[k].iso3.includes(String(s.lang).toLowerCase()),
      );
      if (!lang || !s.url) continue;
      out.push({
        id: await this.register({
          url: s.url,
          lang,
          hint: s.SubEncoding,
          season: q.season,
          episode: q.episode,
        }),
        provider,
        lang,
        label: s.movieReleaseName || s.subtitleFileName || `#${s.id}`,
        file: s.subtitleFileName,
        match: 0,
        downloads: Number(s.g) || 0,
      });
    }
    return out;
  }

  private async fromSubdl(
    q: { type: string; imdbId: string; season?: number; episode?: number },
    langs: string[],
  ): Promise<(SubtitleOption & { file?: string })[]> {
    if (!this.subdlKey) return [];
    const p = new URLSearchParams({
      api_key: this.subdlKey,
      imdb_id: q.imdbId,
      languages: langs.map((l) => LANGS[l].subdl).join(','),
      subs_per_page: '30',
      type: q.type === 'series' ? 'tv' : 'movie',
    });
    if (q.type === 'series') {
      if (q.season) p.set('season_number', String(q.season));
      if (q.episode) p.set('episode_number', String(q.episode));
    }
    const { data } = await this.http.get<SubdlResponse>(
      `https://api.subdl.com/api/v1/subtitles?${p}`,
    );
    if (!data.status)
      throw new Error(data.error ?? data.message ?? 'SubDL error');
    const out: (SubtitleOption & { file?: string })[] = [];
    for (const s of data.subtitles ?? []) {
      const code = String(s.language ?? '').toUpperCase();
      const lang = langs.find((k) => LANGS[k].subdl === code);
      if (!lang) continue;
      out.push({
        id: await this.register({
          url: `https://dl.subdl.com${s.url}`,
          lang,
          season: q.season,
          episode: q.episode,
        }),
        provider: 'SubDL',
        lang,
        label: s.release_name || s.name || 'SubDL',
        file: s.name,
        match: 0,
        downloads: 0,
      });
    }
    return out;
  }
}

interface AddonSub {
  id?: string;
  url?: string;
  lang?: string;
  SubEncoding?: string;
  movieReleaseName?: string;
  subtitleFileName?: string;
  g?: string;
}

interface SubdlResponse {
  status?: boolean;
  error?: string;
  message?: string;
  subtitles?: {
    url: string;
    lang?: string;
    language?: string;
    release_name?: string;
    name?: string;
  }[];
}
