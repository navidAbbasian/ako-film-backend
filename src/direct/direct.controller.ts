import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import type { Request, Response } from 'express';
import type Redis from 'ioredis';
import { IsString, Matches } from 'class-validator';
import { CcloudService } from './ccloud.service';
import { MediaService } from '../torrent/media.service';
import { HlsService } from '../torrent/hls.service';
import { PlayTokens } from '../torrent/play-token';
import { REDIS_CLIENT } from '../redis/redis.module';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt.guard';
import { clientIp, rateLimit } from '../common/rate-limit';
import { attachment } from '../common/download';
import { holdDownloadSlot } from '../common/download-limit';
import { requireSecret } from '../common/secrets';

class DirectResolveDto {
  @IsString()
  @Matches(/^[0-9a-f]{16}$/)
  id: string;
}

const PASS_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'last-modified',
  'etag',
];

/**
 * Direct (non-torrent) HTTP sources — the CCloud catalogue.
 * Files are usually HTTP-only MKVs (often x265 / Persian-dubbed AC3), which a
 * browser on an HTTPS site can't play. So they go through the same pipeline
 * as torrents: probe → raw (Range proxy) for MP4, or ffmpeg `live` otherwise.
 */
@Controller('direct')
export class DirectController {
  private readonly logger = new Logger(DirectController.name);
  private readonly tokens: PlayTokens;
  private readonly requireLogin: boolean;
  private readonly hlsMode: string;

  constructor(
    private readonly ccloud: CcloudService,
    private readonly media: MediaService,
    private readonly hls: HlsService,
    config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.tokens = new PlayTokens(
      requireSecret(config, 'PLAY_TOKEN_SECRET', 'JWT_SECRET'),
    );
    this.requireLogin = config.get<string>('PLAY_REQUIRES_LOGIN') === 'true';
    this.hlsMode = config.get<string>('HLS_MODE') || 'all';
  }

  /** GET /api/direct?type=movie|tv&title=…&year=…&season=…&episode=… */
  @Get()
  async list(
    @Query('type') type: string,
    @Query('title') title: string,
    @Query('year') year?: string,
    @Query('season') season?: string,
    @Query('episode') episode?: string,
  ) {
    if (type !== 'movie' && type !== 'tv')
      throw new BadRequestException('bad type');
    const sources = await this.ccloud.sources({
      type,
      title: (title ?? '').slice(0, 120),
      year: Number(year) || undefined,
      season: Number(season) || undefined,
      episode: Number(episode) || undefined,
    });
    // Upstream URLs stay on the server; clients play through /direct/:id/*.
    return {
      enabled: this.ccloud.enabled,
      sources: sources.map((s) => ({ ...s, url: undefined })),
    };
  }

  /** Same contract as /play/resolve, for a direct source id. */
  @Post('resolve')
  @HttpCode(200)
  @UseGuards(OptionalJwtAuthGuard)
  async resolve(@Body() dto: DirectResolveDto, @Req() req: Request) {
    const user = (req as Request & { user?: { id: string } | null }).user;
    if (this.requireLogin && !user)
      throw new UnauthorizedException('Log in to watch');
    await rateLimit(this.redis, `resolve:${user?.id ?? clientIp(req)}`, 30, 60);
    const src = await this.ccloud.urlFor(dto.id);
    if (!src) throw new NotFoundException('Unknown source — reload the page');
    return {
      infoHash: `direct-${dto.id}`,
      base: `/direct/${dto.id}`,
      name: src.fileName,
      fileIdx: 0,
      fileName: src.fileName,
      fileSize: 0,
      token: this.tokens.sign(`direct-${dto.id}`),
      fallbackUrl: src.url,
      files: [],
    };
  }

  @Get(':id/probe')
  async probe(@Param('id') id: string, @Query('t') t?: string) {
    const src = await this.authorize(id, t);
    const info = await this.media
      .probe(`direct:${id}`, src.url, src.fileName, this.ffmpegInputArgs())
      .catch(() => {
        throw new ServiceUnavailableException(
          'Could not read this file. Try another source.',
        );
      });
    return {
      ...info,
      ffmpeg: true,
      hls: this.hlsMode,
      hlsEfficient: HlsService.efficient(info, src.fileName),
    };
  }

  /** Range-forwarding proxy (HTTPS for HTTP-only hosts, native seeking). */
  @Get(':id/raw')
  async raw(
    @Param('id') id: string,
    @Query('t') t: string | undefined,
    @Query('dl') dl: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const src = await this.authorize(id, t);
    if (dl === '1') {
      if (!req.headers.range || /^bytes=0-$/.test(req.headers.range)) {
        await holdDownloadSlot(
          this.redis,
          clientIp(req),
          Number(process.env.DOWNLOADS_PER_IP ?? 3),
          res,
        );
      }
      res.setHeader('Content-Disposition', attachment(src.fileName));
    }
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      const upstream = await axios.get<NodeJS.ReadableStream>(src.url, {
        responseType: 'stream',
        signal: controller.signal,
        validateStatus: () => true,
        maxRedirects: 5,
        timeout: 20000,
        httpAgent: this.ccloud.httpAgent,
        httpsAgent: this.ccloud.httpAgent,
        headers: req.headers.range ? { Range: req.headers.range } : {},
      });
      res.status(upstream.status);
      for (const h of PASS_HEADERS) {
        const v = upstream.headers[h] as string | undefined;
        if (v) res.setHeader(h, v);
      }
      if (/\.mkv$/i.test(src.fileName))
        res.setHeader('content-type', 'video/x-matroska');
      upstream.data.pipe(res);
    } catch (err) {
      if (!res.headersSent) res.status(502).end();
      this.logger.warn(`direct raw failed: ${(err as Error).message}`);
    }
  }

  /** ffmpeg fragmented MP4 from `start` with the chosen audio track. */
  /** HLS playlist for a direct file (same as the torrent endpoints). */
  @Get(':id/hls/index.m3u8')
  async hlsPlaylist(
    @Param('id') id: string,
    @Query('t') t: string | undefined,
    @Query('audio') audioQ: string | undefined,
    @Res() res: Response,
  ) {
    const src = await this.authorize(id, t);
    const plan = await this.hlsPlan(id, src);
    res
      .status(200)
      .type('application/vnd.apple.mpegurl')
      .set('Cache-Control', 'no-store')
      .send(
        this.hls.playlist(
          plan,
          Math.max(0, Number(audioQ) || 0),
          `?t=${encodeURIComponent(t ?? '')}`,
        ),
      );
  }

  @Get(':id/hls/:audio/:segment')
  async hlsSegment(
    @Param('id') id: string,
    @Param('audio', ParseIntPipe) audio: number,
    @Param('segment') segment: string,
    @Query('t') t: string | undefined,
    @Res() res: Response,
  ) {
    const src = await this.authorize(id, t);
    const m = /^(\d+)\.ts$/.exec(segment);
    if (!m) throw new NotFoundException();
    const plan = await this.hlsPlan(id, src);
    const file = await this.hls
      .segment(
        `direct-${id}`,
        audio,
        Number(m[1]),
        plan,
        src.url,
        this.ffmpegInputArgs(),
      )
      .catch((err: Error) => {
        if (err.message === 'busy') {
          throw new ServiceUnavailableException(
            'The server is busy converting other videos. Please try again shortly.',
          );
        }
        throw new NotFoundException(err.message);
      });
    res.set({
      'Content-Type': 'video/mp2t',
      'Cache-Control': 'private, max-age=3600',
    });
    res.sendFile(file);
  }

  private async hlsPlan(id: string, src: { url: string; fileName: string }) {
    const args = this.ffmpegInputArgs();
    const info = await this.media
      .probe(`direct:${id}`, src.url, src.fileName, args)
      .catch(() => {
        throw new ServiceUnavailableException(
          'Could not read this file. Try another source.',
        );
      });
    const agent = this.ccloud.httpAgent;
    const size = await axios
      .head(src.url, {
        timeout: 15000,
        maxRedirects: 5,
        httpAgent: agent,
        httpsAgent: agent,
      })
      .then((r) => Number(r.headers['content-length']) || 0)
      .catch(() => 0);
    const readRange = async (start: number, end: number) => {
      const r = await axios.get<ArrayBuffer>(src.url, {
        responseType: 'arraybuffer',
        timeout: 30000,
        maxRedirects: 5,
        httpAgent: agent,
        httpsAgent: agent,
        headers: { Range: `bytes=${start}-${end}` },
      });
      return Buffer.from(r.data);
    };
    return this.hls.plan(`direct-${id}`, info, src.fileName, readRange, size);
  }

  /** Real start time for a live stream requested at ?start= (keyframe). */
  @Get(':id/seek')
  async seek(
    @Param('id') id: string,
    @Query('t') t: string | undefined,
    @Query('start') startQ: string | undefined,
  ) {
    const src = await this.authorize(id, t);
    const args = this.ffmpegInputArgs();
    const info = await this.media
      .probe(`direct:${id}`, src.url, src.fileName, args)
      .catch(() => null);
    const start = Math.max(0, Number(startQ) || 0);
    return {
      start: await this.media.seekPoint(
        src.url,
        start,
        !info || info.mode === 'transcode',
        args,
      ),
    };
  }

  @Get(':id/live')
  async live(
    @Param('id') id: string,
    @Query('t') t: string | undefined,
    @Query('start') startQ: string | undefined,
    @Query('audio') audioQ: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const src = await this.authorize(id, t);
    const args = this.ffmpegInputArgs();
    const info = await this.media
      .probe(`direct:${id}`, src.url, src.fileName, args)
      .catch(() => null);
    const reencode = !info || info.mode === 'transcode';
    if (!this.media.canStart(reencode)) {
      throw new ServiceUnavailableException(
        'The server is busy converting other videos. Try again shortly.',
      );
    }
    const proc = this.media.start(
      src.url,
      {
        start: Math.max(0, Number(startQ) || 0),
        audio: Math.max(0, Number(audioQ) || 0),
        reencode,
      },
      args,
    );
    res
      .status(200)
      .set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
    proc.stdout!.pipe(res);
    const kill = () => proc.kill('SIGKILL');
    req.on('close', kill);
    res.on('close', kill);
    proc.on('close', () => {
      if (!res.writableEnded) res.end();
    });
  }

  private async authorize(id: string, token: string | undefined) {
    if (!this.tokens.verify(`direct-${id}`, token)) {
      throw new ForbiddenException('Invalid or expired play token');
    }
    const src = await this.ccloud.urlFor(id);
    if (!src) throw new NotFoundException('Unknown source');
    return src;
  }

  /** ffmpeg understands plain HTTP proxies only. */
  private ffmpegInputArgs(): string[] {
    const p = this.ccloud.proxyUrl;
    return p && /^https?:\/\//.test(p) ? ['-http_proxy', p] : [];
  }
}
