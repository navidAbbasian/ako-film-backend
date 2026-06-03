import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
} from '@nestjs/common';
import { TmdbService } from './tmdb.service';

@Controller('media')
export class TmdbController {
  constructor(private readonly tmdb: TmdbService) {}

  @Get('trending')
  trending(@Query('lang') lang?: string) {
    return this.tmdb.trending(toTmdbLang(lang));
  }

  @Get('search')
  search(@Query('q') q: string, @Query('lang') lang?: string) {
    return this.tmdb.search(q ?? '', toTmdbLang(lang));
  }

  @Get(':mediaType/:id')
  detail(
    @Param('mediaType') mediaType: string,
    @Param('id', ParseIntPipe) id: number,
    @Query('lang') lang?: string,
  ) {
    if (mediaType !== 'movie' && mediaType !== 'tv') {
      throw new BadRequestException('mediaType must be "movie" or "tv"');
    }
    return this.tmdb.detail(mediaType, id, toTmdbLang(lang));
  }
}

/** Map UI locale (fa/en) to a TMDB language tag. */
function toTmdbLang(lang?: string): string | undefined {
  if (lang === 'fa') return 'fa-IR';
  if (lang === 'en') return 'en-US';
  return undefined;
}
