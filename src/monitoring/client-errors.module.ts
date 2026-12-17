import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Module,
  Post,
} from '@nestjs/common';
import type Redis from 'ioredis';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { MonitoringModule } from './monitoring.module';
import { REDIS_CLIENT } from '../redis/redis.module';
import { clientIp, rateLimit } from '../common/rate-limit';
import { MetricsService } from './metrics.service';
import type { Request } from 'express';
import { Req } from '@nestjs/common';

class ClientErrorDto {
  @IsString()
  @MaxLength(200)
  message: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  stack?: string;

  /** Where it happened (page URL) */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  url?: string;

  /** player | page | api */
  @IsOptional()
  @IsIn(['player', 'page', 'api'])
  source?: string;
}

/**
 * Browser-side runtime errors (window.onerror, unhandled rejections, failed
 * player starts) sent by the frontend. They go through the structured logger
 * (level=error, event=client_error) so Grafana/Loki can alert on them, and
 * count in Prometheus (ako_client_errors_total).
 */
@Injectable()
export class ClientErrorsService {
  private readonly logger = new Logger('ClientError');
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly metrics: MetricsService,
  ) {}

  async record(dto: ClientErrorDto, req: Request): Promise<void> {
    const ip = clientIp(req);
    // a broken page can loop; keep it bounded per IP
    await rateLimit(this.redis, `client-error:${ip}`, 20, 60).catch(
      () => undefined,
    );
    const entry = {
      message: dto.message,
      source: dto.source ?? 'page',
      url: dto.url,
      stack: dto.stack,
    };
    this.metrics.observeClientError(entry.source);
    this.logger.error({ ...entry, ip }, `client error: ${dto.message}`);
  }
}

@Controller('client-errors')
export class ClientErrorsController {
  constructor(private readonly service: ClientErrorsService) {}

  @Post()
  @HttpCode(204)
  report(@Body() dto: ClientErrorDto, @Req() req: Request) {
    return this.service.record(dto, req);
  }
}

@Module({
  imports: [MonitoringModule],
  controllers: [ClientErrorsController],
  providers: [ClientErrorsService],
})
export class ClientErrorsModule {}
