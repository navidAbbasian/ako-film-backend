import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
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
