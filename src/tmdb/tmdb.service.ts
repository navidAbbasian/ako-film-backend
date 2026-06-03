import {
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const IMG_BASE = 'https://image.tmdb.org/t/p';
const CACHE_TTL_SECONDS = 60 * 60 * 6; // 6h — metadata barely changes

export interface MediaSummary {
  id: number;
  mediaType: 'movie' | 'tv';
  title: string;
  overview: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  releaseDate: string | null;
  voteAverage: number;
}

@Injectable()
export class TmdbService {
  private readonly logger = new Logger(TmdbService.name);
  private readonly http: AxiosInstance;
  private readonly apiKey: string;
  private readonly language: string;

  constructor(
    config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.apiKey = config.get<string>('TMDB_API_KEY', '');
    this.language = config.get<string>('TMDB_LANGUAGE', 'en-US');
    this.http = axios.create({ baseURL: TMDB_BASE, timeout: 10000 });
  }

  // ---- public API ----

  async trending(language?: string): Promise<MediaSummary[]> {
    const data = await this.get<{ results: RawMedia[] }>(
      '/trending/all/week',
      { language: language ?? this.language },
    );
    return data.results
      .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
      .map((r) => this.toSummary(r));
  }

  async search(query: string, language?: string): Promise<MediaSummary[]> {
    if (!query.trim()) return [];
    const data = await this.get<{ results: RawMedia[] }>('/search/multi', {
      query,
      include_adult: 'false',
      language: language ?? this.language,
    });
    return data.results
      .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
      .map((r) => this.toSummary(r));
  }

  async detail(
    mediaType: 'movie' | 'tv',
    id: number,
    language?: string,
  ): Promise<MediaDetail> {
    const raw = await this.get<RawDetail>(`/${mediaType}/${id}`, {
      language: language ?? this.language,
      append_to_response: 'credits,videos,external_ids',
    });
    return this.toDetail(mediaType, raw);
  }

  // ---- internals ----

  /** GET with Redis cache. Cache key includes path + sorted params. */
  private async get<T>(
    path: string,
    params: Record<string, string>,
  ): Promise<T> {
    if (!this.apiKey) {
      throw new InternalServerErrorException(
        'TMDB_API_KEY is not configured. Add it to backend/.env',
      );
    }
    const cacheKey = this.cacheKey(path, params);
    const cached = await this.redis.get(cacheKey).catch(() => null);
    if (cached) return JSON.parse(cached) as T;

    try {
      const { data } = await this.http.get<T>(path, {
        params: { ...params, api_key: this.apiKey },
      });
      await this.redis
        .set(cacheKey, JSON.stringify(data), 'EX', CACHE_TTL_SECONDS)
        .catch(() => undefined);
      return data;
    } catch (err) {
      this.logger.error(`TMDB request failed: ${path}`, err as Error);
      throw new InternalServerErrorException('Upstream metadata error');
    }
  }

  private cacheKey(path: string, params: Record<string, string>): string {
    const sorted = Object.keys(params)
      .sort()
      .map((k) => `${k}=${params[k]}`)
      .join('&');
    return `tmdb:${path}?${sorted}`;
  }

  private img(path: string | null, size: string): string | null {
    return path ? `${IMG_BASE}/${size}${path}` : null;
  }

  private toSummary(r: RawMedia): MediaSummary {
    return {
      id: r.id,
      mediaType: r.media_type,
      title: r.title ?? r.name ?? 'Untitled',
      overview: r.overview ?? '',
      posterUrl: this.img(r.poster_path, 'w500'),
      backdropUrl: this.img(r.backdrop_path, 'w1280'),
      releaseDate: r.release_date ?? r.first_air_date ?? null,
      voteAverage: r.vote_average ?? 0,
    };
  }

  private toDetail(mediaType: 'movie' | 'tv', r: RawDetail): MediaDetail {
    return {
      id: r.id,
      mediaType,
      imdbId: r.imdb_id ?? r.external_ids?.imdb_id ?? null,
      title: r.title ?? r.name ?? 'Untitled',
      overview: r.overview ?? '',
      tagline: r.tagline ?? null,
      posterUrl: this.img(r.poster_path, 'w500'),
      backdropUrl: this.img(r.backdrop_path, 'original'),
      releaseDate: r.release_date ?? r.first_air_date ?? null,
      runtime: r.runtime ?? r.episode_run_time?.[0] ?? null,
      voteAverage: r.vote_average ?? 0,
      genres: (r.genres ?? []).map((g) => g.name),
      cast: (r.credits?.cast ?? []).slice(0, 12).map((c) => ({
        name: c.name,
        character: c.character,
        profileUrl: this.img(c.profile_path, 'w185'),
      })),
      trailerKey:
        (r.videos?.results ?? []).find(
          (v) => v.site === 'YouTube' && v.type === 'Trailer',
        )?.key ?? null,
      seasons:
        mediaType === 'tv'
          ? (r.seasons ?? [])
              // Drop "Specials" (season 0) and empty seasons
              .filter((s) => s.season_number > 0 && s.episode_count > 0)
              .map((s) => ({
                seasonNumber: s.season_number,
                name: s.name,
                episodeCount: s.episode_count,
              }))
          : [],
    };
  }
}

// ---- raw TMDB shapes (partial) ----

interface RawMedia {
  id: number;
  media_type: 'movie' | 'tv';
  title?: string;
  name?: string;
  overview?: string;
  poster_path: string | null;
  backdrop_path: string | null;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
}

interface RawDetail extends RawMedia {
  imdb_id?: string;
  external_ids?: { imdb_id?: string };
  tagline?: string;
  runtime?: number;
  episode_run_time?: number[];
  genres?: { id: number; name: string }[];
  credits?: {
    cast?: { name: string; character: string; profile_path: string | null }[];
  };
  videos?: { results?: { site: string; type: string; key: string }[] };
  seasons?: { season_number: number; name: string; episode_count: number }[];
}

export interface MediaDetail {
  id: number;
  mediaType: 'movie' | 'tv';
  imdbId: string | null;
  title: string;
  overview: string;
  tagline: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  releaseDate: string | null;
  runtime: number | null;
  voteAverage: number;
  genres: string[];
  cast: { name: string; character: string; profileUrl: string | null }[];
  trailerKey: string | null;
  seasons: { seasonNumber: number; name: string; episodeCount: number }[];
}
