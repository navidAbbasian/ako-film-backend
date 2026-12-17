import {
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Res,
  HttpCode,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { PlayTokens } from './play-token';
import { requireSecret } from '../common/secrets';

/**
 * Permission check for an edge cache (nginx `auth_request`). The edge
 * caches media by path — without the per-user token — so before serving a
 * cached segment it asks here whether *this* request's token is valid for
 * *this* file. The edge caches the answer for a few minutes, so this costs
 * one tiny request per viewer, not one per segment.
 */
@Controller('edge')
export class EdgeController {
  private readonly tokens: PlayTokens;

  constructor(config: ConfigService) {
    this.tokens = new PlayTokens(
      requireSecret(config, 'PLAY_TOKEN_SECRET', 'JWT_SECRET'),
    );
  }

  @Get('auth')
  @HttpCode(204)
  auth(
    @Headers('x-original-uri') uri: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): void {
    if (!EdgeController.allowed(this.tokens, uri ?? ''))
      throw new ForbiddenException();
    // the edge also requires this header, so a generic 2xx from anything
    // else (e.g. a misrouted request) can never count as "allowed"
    res.setHeader('X-Edge-Auth', 'ok');
  }

  /** Token in ?t= must be signed for the file named in the path. */
  static allowed(tokens: PlayTokens, uri: string): boolean {
    const [path, query = ''] = uri.split('?');
    const t = new URLSearchParams(query).get('t') ?? undefined;
    const torrent = /^\/api\/play\/([0-9a-f]{40})\/\d+\//.exec(path);
    if (torrent) return tokens.verify(torrent[1], t);
    const direct = /^\/api\/direct\/([0-9a-f]{16})\//.exec(path);
    if (direct) return tokens.verify(`direct-${direct[1]}`, t);
    return false;
  }
}
