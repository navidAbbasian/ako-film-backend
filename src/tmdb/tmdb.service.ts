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
import { FA_GENRES } from './genres-fa';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const IMG_BASE = 'https://image.tmdb.org/t/p';
const CACHE_TTL_SECONDS = 60 * 60 * 6; // 6h — metadata barely changes
const SUGGEST_TTL_SECONDS = 60 * 60; // 1h for live-search suggestions
/** Language used to fill in blanks when the requested translation is empty. */
const FALLBACK_LANG = 'en-US';

export type MediaType = 'movie' | 'tv';
export type TimeWindow = 'day' | 'week';
export type MovieListKind = 'now_playing' | 'upcoming';
export type TvListKind = 'on_the_air' | 'airing_today';

export interface MediaSummary {
  id: number;
  mediaType: MediaType;
  title: string;
  overview: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  releaseDate: string | null;
  voteAverage: number;
  /** Localized (e.g. Persian) title when it differs from `title`. */
  localTitle?: string | null;
  genreIds?: number[];
}

/** Home hero carousel item: a summary plus logo + genre names. */
export interface FeaturedItem extends MediaSummary {
  logoUrl: string | null;
  genres: string[];
}

export interface Genre {
  id: number;
  name: string;
}

export interface Episode {
  episodeNumber: number;
  seasonNumber: number;
  name: string;
  overview: string;
  stillUrl: string | null;
  airDate: string | null;
  runtime: number | null;
  voteAverage: number;
}

export interface SeasonDetail {
  seasonNumber: number;
  name: string;
  overview: string;
  posterUrl: string | null;
  airDate: string | null;
  episodes: Episode[];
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

  // ---- public API: lists (all return MediaSummary[]) ----

  /** Trending; `type` = all | movie | tv, `window` = day | week. */
  trending(
    language?: string,
    window: TimeWindow = 'week',
    type: MediaType | 'all' = 'all',
    page = 1,
  ): Promise<MediaSummary[]> {
    return this.list(`/trending/${type}/${window}`, {}, language, page);
  }

  async search(
    query: string,
    language?: string,
    page = 1,
  ): Promise<MediaSummary[]> {
    if (!query.trim()) return [];
    return this.list(
      '/search/multi',
      { query, include_adult: 'false' },
      language,
      page,
    );
  }

  popular(type: MediaType, language?: string, page = 1) {
    return this.list(`/${type}/popular`, {}, language, page, type);
  }

  topRated(type: MediaType, language?: string, page = 1) {
    return this.list(`/${type}/top_rated`, {}, language, page, type);
  }

  movieList(kind: MovieListKind, language?: string, page = 1) {
    return this.list(`/movie/${kind}`, {}, language, page, 'movie');
  }

  tvList(kind: TvListKind, language?: string, page = 1) {
    return this.list(`/tv/${kind}`, {}, language, page, 'tv');
  }

  /** Discover by genre (optional). Sorted by popularity unless `sort` given. */
  /**
   * Discover with optional genre, original language, origin country and a
   * `top` mode (rating-sorted with a high vote floor — "Top 250").
   */
  discover(
    type: MediaType,
    opts: {
      genre?: number;
      sort?: string;
      page?: number;
      originalLanguage?: string;
      country?: string;
      top?: boolean;
    },
    language?: string,
  ) {
    const params: Record<string, string> = {
      include_adult: 'false',
      sort_by: opts.top
        ? 'vote_average.desc'
        : (opts.sort ?? 'popularity.desc'),
    };
    if (opts.genre) params.with_genres = String(opts.genre);
    if (opts.originalLanguage) {
      params.with_original_language = opts.originalLanguage;
    }
    if (opts.country) params.with_origin_country = opts.country;
    const regional = !!(opts.originalLanguage || opts.country);

    if (opts.top) {
      // Top 250: only widely-rated titles (lower floor for regional lists)
      const floor = type === 'movie' ? 3000 : 1500;
      params['vote_count.gte'] = String(
        regional ? Math.round(floor / 10) : floor,
      );
    } else if (params.sort_by.startsWith('vote_average')) {
      // Avoid obscure entries with a handful of votes when sorting by rating
      params['vote_count.gte'] = regional ? '50' : '200';
    }
    // "Newest" = already released, with at least a few votes (skips junk)
    if (params.sort_by.endsWith('_date.desc')) {
      const field =
        type === 'movie' ? 'primary_release_date' : 'first_air_date';
      params.sort_by = `${field}.desc`;
      // day granularity keeps the cache key stable for 24h
      params[`${field}.lte`] = new Date().toISOString().slice(0, 10);
      params['vote_count.gte'] = regional ? '5' : '20';
    }
    return this.list(`/discover/${type}`, params, language, opts.page, type);
  }

  /**
   * Live-search suggestions: top 8 movies/series (people dropped). One en-US
   * request — TMDB matches Persian queries against translations anyway, and
   * we show original titles/posters. Cached 1h.
   */
  /**
   * Type-ahead suggestions. TMDB's multi search only matches whole words
   * ("dex" misses "Dexter"), so we also ask the movie and TV searches —
   * which do prefix matching — and rank by "title starts with what was
   * typed" × popularity.
   */
  async suggest(query: string): Promise<MediaSummary[]> {
    const q = query.trim().slice(0, 80).toLowerCase();
    if (q.length < 2) return [];
    const params = {
      query: q,
      include_adult: 'false',
      language: FALLBACK_LANG,
      page: '1',
    };
    const [multi, movies, shows] = await Promise.all(
      (['/search/multi', '/search/movie', '/search/tv'] as const).map((path) =>
        this.get<{ results: RawMedia[] }>(
          path,
          params,
          SUGGEST_TTL_SECONDS,
        ).catch(() => ({ results: [] as RawMedia[] })),
      ),
    );
    const all: RawMedia[] = [
      ...(multi.results ?? []).filter(
        (r) => r.media_type === 'movie' || r.media_type === 'tv',
      ),
      ...(movies.results ?? []).map((r) => ({
        ...r,
        media_type: 'movie' as const,
      })),
      ...(shows.results ?? []).map((r) => ({
        ...r,
        media_type: 'tv' as const,
      })),
    ];
    const seen = new Set<string>();
    const score = (r: RawMedia) => {
      const title = (r.title ?? r.name ?? '').toLowerCase();
      const pop =
        Math.log10((r.popularity ?? 0) + 1) +
        Math.log10((r.vote_count ?? 0) + 1) / 2;
      const boost = title.startsWith(q)
        ? 3
        : title.split(/[^a-z0-9\u0600-\u06ff]+/).some((w) => w.startsWith(q))
          ? 2
          : 1;
      return boost * (pop + 0.1);
    };
    return all
      .filter((r) => {
        const k = `${r.media_type}:${r.id}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => score(b) - score(a))
      .slice(0, 8)
      .map((r) => ({
        ...this.toSummary(r),
        posterUrl: this.img(r.poster_path, 'w185'),
        overview: '',
      }));
  }

  async genres(type: MediaType, language?: string): Promise<Genre[]> {
    const lang = language ?? this.language;
    const data = await this.get<{ genres: Genre[] }>(`/genre/${type}/list`, {
      // Persian names come from our own table; English list gives the ids
      language: lang === 'fa-IR' ? FALLBACK_LANG : lang,
    });
    return data.genres.map((g) => ({
      id: g.id,
      name: this.genreName(g, lang),
    }));
  }

  async recommendations(
    type: MediaType,
    id: number,
    language?: string,
  ): Promise<MediaSummary[]> {
    return this.list(`/${type}/${id}/recommendations`, {}, language, 1, type);
  }

  /**
   * Home hero carousel: today's trending titles that have a backdrop, with an
   * English title logo (when TMDB has one) and localized genre names.
   */
  async featured(language?: string, count = 8): Promise<FeaturedItem[]> {
    const lang = language ?? this.language;
    const [items, movieGenres, tvGenres] = await Promise.all([
      this.trending(lang, 'day'),
      this.genres('movie', lang).catch((): Genre[] => []),
      this.genres('tv', lang).catch((): Genre[] => []),
    ]);
    const names = new Map(
      [...tvGenres, ...movieGenres].map((g) => [g.id, g.name]),
    );
    const picked = items.filter((m) => m.backdropUrl).slice(0, count);
    return Promise.all(
      picked.map(async (m) => {
        const images = await this.get<{ logos?: RawImage[] }>(
          `/${m.mediaType}/${m.id}/images`,
          { include_image_language: 'en,null' },
        ).catch(() => null);
        return {
          ...m,
          backdropUrl: m.backdropUrl?.replace('/w1280/', '/original/') ?? null,
          logoUrl: this.pickLogo(images?.logos),
          genres: (m.genreIds ?? [])
            .map((id) => names.get(id))
            .filter((n): n is string => !!n)
            .slice(0, 3),
        };
      }),
    );
  }

  // ---- public API: detail ----

  async detail(
    mediaType: MediaType,
    id: number,
    language?: string,
  ): Promise<MediaDetail> {
    const lang = language ?? this.language;
    const raw = await this.get<RawDetail>(`/${mediaType}/${id}`, {
      language: lang,
      append_to_response: 'credits,videos,external_ids,recommendations',
    });

    // Original (en-US) title, artwork, credits and logo; localized texts
    // (overview/tagline/genres) stay in `lang`, falling back to English.
    const en = await this.get<RawDetail>(`/${mediaType}/${id}`, {
      language: FALLBACK_LANG,
      append_to_response: 'credits,images',
      include_image_language: 'en,null',
    }).catch(() => null);
    let logoUrl: string | null = null;
    let localTitle: string | null = null;
    if (en) {
      const localName = raw.title ?? raw.name ?? null;
      raw.title = en.title ?? raw.title;
      raw.name = en.name ?? raw.name;
      const enName = en.title ?? en.name ?? null;
      localTitle = localName && localName !== enName ? localName : null;
      raw.poster_path = en.poster_path ?? raw.poster_path;
      raw.backdrop_path = en.backdrop_path ?? raw.backdrop_path;
      raw.overview = raw.overview || en.overview;
      raw.tagline = raw.tagline || (lang === FALLBACK_LANG ? en.tagline : '');
      if (en.credits) raw.credits = en.credits;
      if (en.created_by) raw.created_by = en.created_by;
      logoUrl = this.pickLogo(en.images?.logos);
    }
    // No localized trailer? Fall back to any language.
    const hasTrailer = (raw.videos?.results ?? []).some(isYoutubeTrailer);
    if (!hasTrailer && lang !== FALLBACK_LANG) {
      const vids = await this.get<RawDetail['videos']>(
        `/${mediaType}/${id}/videos`,
        { language: FALLBACK_LANG },
      ).catch(() => undefined);
      if (vids) raw.videos = vids;
    }

    const recommendations = await this.withFallback(
      (raw.recommendations?.results ?? []).map((r) =>
        this.toSummary(r, mediaType),
      ),
      `/${mediaType}/${id}/recommendations`,
      {},
      lang,
    );

    return {
      ...this.toDetail(mediaType, raw, recommendations, lang),
      localTitle,
      logoUrl,
    };
  }

  async season(
    tvId: number,
    seasonNumber: number,
    language?: string,
  ): Promise<SeasonDetail> {
    const lang = language ?? this.language;
    const raw = await this.get<RawSeason>(
      `/tv/${tvId}/season/${seasonNumber}`,
      {
        language: lang,
      },
    );

    // Fill empty / generic episode texts from English
    const needsFallback =
      lang !== FALLBACK_LANG &&
      (raw.episodes ?? []).some((e) => !e.overview || !e.name);
    let en: RawSeason | null = null;
    if (needsFallback) {
      en = await this.get<RawSeason>(`/tv/${tvId}/season/${seasonNumber}`, {
        language: FALLBACK_LANG,
      }).catch(() => null);
    }
    const enByNumber = new Map(
      (en?.episodes ?? []).map((e) => [e.episode_number, e]),
    );

    return {
      seasonNumber: raw.season_number,
      name: raw.name ?? '',
      overview: raw.overview || en?.overview || '',
      posterUrl: this.img(raw.poster_path ?? null, 'w342'),
      airDate: raw.air_date ?? null,
      episodes: (raw.episodes ?? []).map((e) => {
        const fb = enByNumber.get(e.episode_number);
        return {
          episodeNumber: e.episode_number,
          seasonNumber: e.season_number,
          name: e.name || fb?.name || '',
          overview: e.overview || fb?.overview || '',
          stillUrl: this.img(e.still_path ?? null, 'w300'),
          stillHdUrl: this.img(e.still_path ?? null, 'w1280'),
          airDate: e.air_date ?? null,
          runtime: e.runtime ?? null,
          voteAverage: e.vote_average ?? 0,
        };
      }),
    };
  }

  // ---- internals ----

  /**
   * Fetch a paged TMDB list, map it to summaries, and fill empty
   * overviews/titles from English (fetched only when needed).
   */
  private async list(
    path: string,
    params: Record<string, string>,
    language: string | undefined,
    page = 1,
    forcedType?: MediaType,
  ): Promise<MediaSummary[]> {
    const lang = language ?? this.language;
    const fullParams = { ...params, page: String(clampPage(page)) };
    const data = await this.get<{ results: RawMedia[] }>(path, {
      ...fullParams,
      language: lang,
    });
    const items = (data.results ?? [])
      .filter(
        (r) => forcedType || r.media_type === 'movie' || r.media_type === 'tv',
      )
      .map((r) => this.toSummary(r, forcedType));
    return this.withFallback(items, path, fullParams, lang);
  }

  /**
   * Titles and artwork are always the ORIGINAL (en-US) ones — TMDB fa-IR
   * returns Persian-translated titles and Persian posters, which we don't
   * want. Overviews stay localized, falling back to English when empty.
   */
  private async withFallback(
    items: MediaSummary[],
    path: string,
    params: Record<string, string>,
    lang: string,
  ): Promise<MediaSummary[]> {
    if (lang === FALLBACK_LANG) return items;
    const en = await this.get<{ results: RawMedia[] }>(path, {
      ...params,
      language: FALLBACK_LANG,
    }).catch(() => null);
    if (!en) return items;
    const byId = new Map((en.results ?? []).map((r) => [r.id, r]));
    return items.map((item) => {
      const fb = byId.get(item.id);
      if (!fb) return item;
      const enTitle = fb.title || fb.name || '';
      return {
        ...item,
        title: enTitle || item.title || 'Untitled',
        localTitle: item.title && item.title !== enTitle ? item.title : null,
        overview: item.overview || fb.overview || '',
        posterUrl: this.img(fb.poster_path, 'w500') ?? item.posterUrl,
        backdropUrl: this.img(fb.backdrop_path, 'w1280') ?? item.backdropUrl,
      };
    });
  }

  /** GET with Redis cache. Cache key includes path + sorted params. */
  private async get<T>(
    path: string,
    params: Record<string, string>,
    ttlSeconds = CACHE_TTL_SECONDS,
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
        .set(cacheKey, JSON.stringify(data), 'EX', ttlSeconds)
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

  /** Best English (else language-neutral) PNG logo, w500. */
  private pickLogo(logos?: RawImage[]): string | null {
    const png = (logos ?? []).filter((l) => l.file_path.endsWith('.png'));
    const best =
      png.find((l) => l.iso_639_1 === 'en') ??
      png.find((l) => !l.iso_639_1) ??
      null;
    return best ? this.img(best.file_path, 'w500') : null;
  }

  private genreName(g: Genre, lang: string): string {
    if (lang === 'fa-IR') return FA_GENRES[g.id] ?? g.name ?? '';
    return g.name ?? '';
  }

  private img(path: string | null, size: string): string | null {
    return path ? `${IMG_BASE}/${size}${path}` : null;
  }

  private toSummary(r: RawMedia, forcedType?: MediaType): MediaSummary {
    return {
      id: r.id,
      mediaType: forcedType ?? r.media_type ?? (r.title ? 'movie' : 'tv'),
      title: r.title ?? r.name ?? '',
      overview: r.overview ?? '',
      posterUrl: this.img(r.poster_path, 'w500'),
      backdropUrl: this.img(r.backdrop_path, 'w1280'),
      releaseDate: r.release_date || r.first_air_date || null,
      voteAverage: r.vote_average ?? 0,
      genreIds: r.genre_ids ?? [],
    };
  }

  private toDetail(
    mediaType: MediaType,
    r: RawDetail,
    recommendations: MediaSummary[],
    lang: string,
  ): MediaDetail {
    const crewJobs = ['Director', 'Screenplay', 'Writer', 'Novel', 'Story'];
    const crew: { name: string; job: string }[] = [
      ...(r.created_by ?? []).map((c) => ({ name: c.name, job: 'Creator' })),
      ...(r.credits?.crew ?? [])
        .filter((c) => crewJobs.includes(c.job))
        .map((c) => ({ name: c.name, job: c.job })),
    ]
      // de-duplicate by person+job, keep the first few
      .filter(
        (c, i, arr) =>
          arr.findIndex((o) => o.name === c.name && o.job === c.job) === i,
      )
      .slice(0, 6);

    return {
      id: r.id,
      mediaType,
      imdbId: r.imdb_id ?? r.external_ids?.imdb_id ?? null,
      title: r.title ?? r.name ?? 'Untitled',
      originalTitle: r.original_title ?? r.original_name ?? null,
      overview: r.overview ?? '',
      tagline: r.tagline || null,
      posterUrl: this.img(r.poster_path, 'w500'),
      backdropUrl: this.img(r.backdrop_path, 'original'),
      releaseDate: r.release_date || r.first_air_date || null,
      runtime: r.runtime ?? r.episode_run_time?.[0] ?? null,
      voteAverage: r.vote_average ?? 0,
      voteCount: r.vote_count ?? 0,
      genres: (r.genres ?? []).map((g) => this.genreName(g, lang)),
      genreIds: (r.genres ?? []).map((g) => g.id),
      cast: (r.credits?.cast ?? []).slice(0, 15).map((c) => ({
        name: c.name,
        character: c.character,
        profileUrl: this.img(c.profile_path, 'w185'),
      })),
      crew,
      trailerKey:
        (r.videos?.results ?? []).find(isYoutubeTrailer)?.key ??
        (r.videos?.results ?? []).find((v) => v.site === 'YouTube')?.key ??
        null,
      seasons:
        mediaType === 'tv'
          ? (r.seasons ?? [])
              // Drop "Specials" (season 0) and empty seasons
              .filter((s) => s.season_number > 0 && s.episode_count > 0)
              .map((s) => ({
                seasonNumber: s.season_number,
                name: s.name,
                episodeCount: s.episode_count,
                posterUrl: this.img(s.poster_path ?? null, 'w342'),
                airDate: s.air_date ?? null,
              }))
          : [],
      recommendations,
    };
  }
}

function isYoutubeTrailer(v: { site: string; type: string }): boolean {
  return v.site === 'YouTube' && v.type === 'Trailer';
}

function clampPage(page: number): number {
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), 500); // TMDB caps at 500
}

// ---- raw TMDB shapes (partial) ----

interface RawMedia {
  id: number;
  media_type?: MediaType;
  title?: string;
  name?: string;
  overview?: string;
  poster_path: string | null;
  backdrop_path: string | null;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  vote_count?: number;
  popularity?: number;
  genre_ids?: number[];
}

interface RawDetail extends RawMedia {
  imdb_id?: string;
  original_title?: string;
  original_name?: string;
  external_ids?: { imdb_id?: string };
  tagline?: string;
  runtime?: number;
  episode_run_time?: number[];
  genres?: { id: number; name: string }[];
  created_by?: { name: string }[];
  credits?: {
    cast?: { name: string; character: string; profile_path: string | null }[];
    crew?: { name: string; job: string }[];
  };
  videos?: { results?: { site: string; type: string; key: string }[] };
  recommendations?: { results?: RawMedia[] };
  images?: { logos?: RawImage[] };
  seasons?: {
    season_number: number;
    name: string;
    episode_count: number;
    poster_path?: string | null;
    air_date?: string | null;
  }[];
}

interface RawImage {
  file_path: string;
  iso_639_1: string | null;
  vote_average?: number;
}

interface RawSeason {
  season_number: number;
  name?: string;
  overview?: string;
  poster_path?: string | null;
  air_date?: string | null;
  episodes?: {
    episode_number: number;
    season_number: number;
    name?: string;
    overview?: string;
    still_path?: string | null;
    air_date?: string | null;
    runtime?: number | null;
    vote_average?: number;
  }[];
}

export interface MediaDetail {
  id: number;
  mediaType: MediaType;
  imdbId: string | null;
  /** Original/English title (never Persian-translated). */
  title: string;
  /** Localized title (e.g. Persian) when it differs from `title`. */
  localTitle?: string | null;
  /** English title logo (PNG, w500) if TMDB has one. */
  logoUrl?: string | null;
  originalTitle: string | null;
  overview: string;
  tagline: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  releaseDate: string | null;
  runtime: number | null;
  voteAverage: number;
  voteCount: number;
  genres: string[];
  genreIds: number[];
  cast: { name: string; character: string; profileUrl: string | null }[];
  crew: { name: string; job: string }[];
  trailerKey: string | null;
  seasons: {
    seasonNumber: number;
    name: string;
    episodeCount: number;
    posterUrl: string | null;
    airDate: string | null;
  }[];
  recommendations: MediaSummary[];
}
