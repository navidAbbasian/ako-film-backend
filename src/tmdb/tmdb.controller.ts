import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { TmdbService, type MediaType } from './tmdb.service';

/**
 * Metadata routes (all under /api/media). Every route accepts `?lang=fa|en`;
 * list routes also accept `?page=n` and return MediaSummary[].
 *
 * NOTE: static routes must stay above the `:mediaType/:id` catch-all.
 */
@Controller('media')
export class TmdbController {
  constructor(private readonly tmdb: TmdbService) {}

  /** ?window=day|week (default week) &type=all|movie|tv (default all) */
  @Get('trending')
  trending(
    @Query('lang') lang?: string,
    @Query('window') window?: string,
    @Query('type') type?: string,
    @Query('page') page?: string,
  ) {
    const w = window === 'day' ? 'day' : 'week';
    const t = type === 'movie' || type === 'tv' ? type : 'all';
    return this.tmdb.trending(toTmdbLang(lang), w, t, toPage(page));
  }

  /** Home hero carousel: trending today + title logos + genre names. */
  @Get('featured')
  featured(@Query('lang') lang?: string) {
    return this.tmdb.featured(toTmdbLang(lang));
  }

  @Get('search')
  search(
    @Query('q') q: string,
    @Query('lang') lang?: string,
    @Query('page') page?: string,
  ) {
    return this.tmdb.search(q ?? '', toTmdbLang(lang), toPage(page));
  }

  @Get('popular/:type')
  popular(
    @Param('type') type: string,
    @Query('lang') lang?: string,
    @Query('page') page?: string,
  ) {
    return this.tmdb.popular(toType(type), toTmdbLang(lang), toPage(page));
  }

  @Get('top-rated/:type')
  topRated(
    @Param('type') type: string,
    @Query('lang') lang?: string,
    @Query('page') page?: string,
  ) {
    return this.tmdb.topRated(toType(type), toTmdbLang(lang), toPage(page));
  }

  @Get('now-playing')
  nowPlaying(@Query('lang') lang?: string, @Query('page') page?: string) {
    return this.tmdb.movieList('now_playing', toTmdbLang(lang), toPage(page));
  }

  @Get('upcoming')
  upcoming(@Query('lang') lang?: string, @Query('page') page?: string) {
    return this.tmdb.movieList('upcoming', toTmdbLang(lang), toPage(page));
  }

  @Get('on-the-air')
  onTheAir(@Query('lang') lang?: string, @Query('page') page?: string) {
    return this.tmdb.tvList('on_the_air', toTmdbLang(lang), toPage(page));
  }

  @Get('airing-today')
  airingToday(@Query('lang') lang?: string, @Query('page') page?: string) {
    return this.tmdb.tvList('airing_today', toTmdbLang(lang), toPage(page));
  }

  /**
   * ?genre=<id> &sort=popularity.desc|vote_average.desc|…_date.desc
   * &language=<iso639-1 original language> &country=<ISO 3166 origin>
   * &top=1 (Top-250 mode) &page=n
   */
  @Get('discover/:type')
  discover(
    @Param('type') type: string,
    @Query('lang') lang?: string,
    @Query('genre') genre?: string,
    @Query('sort') sort?: string,
    @Query('page') page?: string,
    @Query('language') originalLanguage?: string,
    @Query('country') country?: string,
    @Query('top') top?: string,
  ) {
    const g = Number(genre);
    return this.tmdb.discover(
      toType(type),
      {
        genre: Number.isInteger(g) && g > 0 ? g : undefined,
        sort: toSort(sort),
        page: toPage(page),
        originalLanguage: /^[a-z]{2}$/.test(originalLanguage ?? '')
          ? originalLanguage
          : undefined,
        country: /^[A-Z]{2}$/.test(country ?? '') ? country : undefined,
        top: top === '1' || top === 'true',
      },
      toTmdbLang(lang),
    );
  }

  /** Live search: ?q= (≥2 chars) → up to 8 MediaSummary (original titles). */
  @Get('suggest')
  suggest(@Query('q') q?: string) {
    return this.tmdb.suggest(q ?? '');
  }

  @Get('genres/:type')
  genres(@Param('type') type: string, @Query('lang') lang?: string) {
    return this.tmdb.genres(toType(type), toTmdbLang(lang));
  }

  @Get('tv/:id/season/:season')
  season(
    @Param('id', ParseIntPipe) id: number,
    @Param('season', ParseIntPipe) season: number,
    @Query('lang') lang?: string,
  ) {
    return this.tmdb.season(id, season, toTmdbLang(lang));
  }

  @Get(':mediaType/:id/recommendations')
  recommendations(
    @Param('mediaType') mediaType: string,
    @Param('id', ParseIntPipe) id: number,
    @Query('lang') lang?: string,
  ) {
    return this.tmdb.recommendations(toType(mediaType), id, toTmdbLang(lang));
  }

  @Get(':mediaType/:id')
  detail(
    @Param('mediaType') mediaType: string,
    @Param('id', ParseIntPipe) id: number,
    @Query('lang') lang?: string,
  ) {
    return this.tmdb.detail(toType(mediaType), id, toTmdbLang(lang));
  }
}

/** Map UI locale (fa/en) to a TMDB language tag. */
function toTmdbLang(lang?: string): string | undefined {
  if (lang === 'fa') return 'fa-IR';
  if (lang === 'en') return 'en-US';
  return undefined;
}

function toType(value: string): MediaType {
  if (value !== 'movie' && value !== 'tv') {
    throw new BadRequestException('mediaType must be "movie" or "tv"');
  }
  return value;
}

function toPage(value?: string): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

const SORTS = new Set([
  'popularity.desc',
  'vote_average.desc',
  'primary_release_date.desc',
  'first_air_date.desc',
  'revenue.desc',
]);
function toSort(value?: string): string | undefined {
  return value && SORTS.has(value) ? value : undefined;
}
