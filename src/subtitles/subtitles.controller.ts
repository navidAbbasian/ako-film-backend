import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { SubtitlesService } from './subtitles.service';
import { parseBuffer, toSrt, toVtt } from './subtitle-parse';
import { attachment } from '../common/download';

class ParseDto {
  /** Base64 file contents (.srt/.vtt/.ass or a .zip). */
  @IsString()
  @MaxLength(8 * 1024 * 1024)
  data: string;

  @IsOptional()
  @IsIn(['fa', 'en', 'ar', 'tr'])
  lang?: string;
}

@Controller('subtitles')
export class SubtitlesController {
  constructor(private readonly subs: SubtitlesService) {}

  /** GET /api/subtitles?type=movie&imdbId=tt…&langs=fa,en&release=<file name> */
  @Get()
  search(
    @Query('type') type: string,
    @Query('imdbId') imdbId: string,
    @Query('season') season?: string,
    @Query('episode') episode?: string,
    @Query('langs') langs?: string,
    @Query('release') release?: string,
  ) {
    if (type !== 'movie' && type !== 'series') {
      throw new BadRequestException('type must be movie or series');
    }
    if (!/^tt\d+$/.test(imdbId ?? '')) {
      throw new BadRequestException('imdbId must look like tt1234567');
    }
    return this.subs.search({
      type,
      imdbId,
      season: season ? Number(season) : undefined,
      episode: episode ? Number(episode) : undefined,
      langs: (langs ?? 'fa,en').split(',').map((l) => l.trim()),
      release,
    });
  }

  /** Parsed cues as JSON — the web player renders them itself. */
  @Get(':id/cues')
  async cues(@Param('id') id: string) {
    try {
      return await this.subs.cues(id);
    } catch (err) {
      throw new NotFoundException((err as Error).message);
    }
  }

  /** WebVTT (e.g. to download), optional ?offset=seconds. */
  @Get(':id/vtt')
  async vtt(
    @Param('id') id: string,
    @Query('offset') offset: string | undefined,
    @Res() res: Response,
  ) {
    const cues = await this.subs.cues(id).catch((err: Error) => {
      throw new NotFoundException(err.message);
    });
    res.type('text/vtt; charset=utf-8').send(toVtt(cues, Number(offset) || 0));
  }

  /** SRT download (UTF-8, Persian letters fixed), optional ?offset= and ?name=. */
  @Get(':id/srt')
  async srt(
    @Param('id') id: string,
    @Query('offset') offset: string | undefined,
    @Query('name') name: string | undefined,
    @Res() res: Response,
  ) {
    const cues = await this.subs.cues(id).catch((err: Error) => {
      throw new NotFoundException(err.message);
    });
    const file = `${(name || 'subtitle').replace(/\.[a-z0-9]{2,4}$/i, '').slice(0, 150)}.fa.srt`;
    res
      .type('application/x-subrip; charset=utf-8')
      .setHeader('Content-Disposition', attachment(file))
      .send(toSrt(cues, Number(offset) || 0));
  }

  /** A subtitle file the user uploaded from their device → cues. */
  @Post('parse')
  @HttpCode(200)
  parse(@Body() dto: ParseDto) {
    try {
      return parseBuffer(Buffer.from(dto.data, 'base64'), dto.lang ?? 'fa');
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
  }
}
