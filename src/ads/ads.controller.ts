import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { mediaContentType, uploadFileExists } from './ads-upload';
import type Redis from 'ioredis';
import { IsIn } from 'class-validator';
import { AdsService, type AdEvent } from './ads.service';
import { REDIS_CLIENT } from '../redis/redis.module';
import { clientIp, rateLimit } from '../common/rate-limit';
import { MetricsService } from '../monitoring/metrics.service';

class AdEventDto {
  @IsIn(['impression', 'click', 'skip', 'complete'])
  type: AdEvent;
}

/** Public ad endpoints used by the player. */
@Controller('ads')
export class AdsController {
  constructor(
    private readonly ads: AdsService,
    private readonly metrics: MetricsService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** Uploaded ad media (videos / banner images). Supports Range for <video>. */
  @Get('media/:name')
  media(@Param('name') name: string, @Res() res: Response) {
    const file = uploadFileExists(name);
    if (!file) throw new NotFoundException('No such media');
    res.setHeader('Content-Type', mediaContentType(name));
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.sendFile(file);
  }

  /** Global settings: what to show and when (interval, auto-hide…). */
  @Get('config')
  config() {
    return this.ads.publicSettings();
  }

  /** GET /api/ads?kind=preroll|banner */
  @Get()
  list(@Query('kind') kind?: string) {
    if (kind !== 'preroll' && kind !== 'banner') {
      throw new BadRequestException('kind must be preroll or banner');
    }
    return this.ads.active(kind);
  }

  /** Count an impression / click / skip / complete. Fire-and-forget (sendBeacon). */
  @Post(':id/event')
  @HttpCode(204)
  async event(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdEventDto,
    @Req() req: Request,
  ) {
    await rateLimit(this.redis, `ad-event:${clientIp(req)}`, 120, 60).catch(
      () => undefined,
    );
    await this.ads.record(id, dto.type);
    this.metrics.observeAdEvent(dto.type);
  }
}
