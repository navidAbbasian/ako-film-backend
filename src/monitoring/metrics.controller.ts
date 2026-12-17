import { Controller, ForbiddenException, Get, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { MetricsService } from './metrics.service';
import { clientIp } from '../common/rate-limit';

const PRIVATE =
  /^(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1$|::ffff:(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.))/;

/** Prometheus scrape endpoint: private networks only, or ?key=METRICS_TOKEN. */
@Controller('metrics')
export class MetricsController {
  private readonly token: string;
  constructor(
    private readonly metrics: MetricsService,
    config: ConfigService,
  ) {
    this.token = config.get<string>('METRICS_TOKEN') ?? '';
  }

  @Get()
  async get(@Req() req: Request, @Res() res: Response) {
    // clientIp() looks through X-Forwarded-For (trust proxy), so a request
    // proxied by Caddy is judged by the real viewer's public IP, while a
    // direct scrape from Prometheus (private Docker network) is allowed.
    const addr = clientIp(req);
    const ok =
      (this.token && req.query.key === this.token) ||
      (!this.token && PRIVATE.test(addr));
    if (!ok) throw new ForbiddenException();
    res
      .type(this.metrics.registry.contentType)
      .send(await this.metrics.metrics());
  }
}
