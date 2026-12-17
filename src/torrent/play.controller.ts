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
import type { Request, Response } from 'express';
import type Redis from 'ioredis';
import { TorrentService } from './torrent.service';
import { MediaService } from './media.service';
import { HlsService } from './hls.service';
import { PlayTokens } from './play-token';
import { ResolveDto } from './play.dto';
import type { WtFile, WtTorrent } from './webtorrent.types';
import { REDIS_CLIENT } from '../redis/redis.module';
import { OptionalJwtAuthGuard } from '../auth/optional-jwt.guard';
import { clientIp, rateLimit } from '../common/rate-limit';
import { attachment } from '../common/download';
import { holdDownloadSlot } from '../common/download-limit';
import { requireSecret } from '../common/secrets';

const MIME: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  ts: 'video/mp2t',
};

/**
 * Parse a single-range `Range: bytes=…` header (RFC 9110 §14.1.2).
 * Returns null when absent/malformed (serve the whole file), or
 * 'unsatisfiable' when the range lies outside the file.
 */
export function parseRange(
  header: string,
  size: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    // Suffix range: the last N bytes.
    const n = parseInt(m[2], 10);
    if (n === 0) return 'unsatisfiable';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

@Controller('play')
export class PlayController {
  private readonly logger = new Logger(PlayController.name);
  private readonly tokens: PlayTokens;
  private readonly port: number;
  private readonly requireLogin: boolean;
  private readonly resolvePerMinute: number;
  private readonly statsToken: string;
  /** Who gets HLS: 'apple' (iOS/Safari only), 'all', or 'off'. */
  private readonly hlsMode: string;
  private readonly downloadsPerIp: number;

  constructor(
    private readonly torrents: TorrentService,
    private readonly media: MediaService,
    private readonly hls: HlsService,
    config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.tokens = new PlayTokens(
      requireSecret(config, 'PLAY_TOKEN_SECRET', 'JWT_SECRET'),
    );
    this.port = Number(config.get('PORT')) || 4000;
    this.requireLogin = config.get<string>('PLAY_REQUIRES_LOGIN') === 'true';
    this.resolvePerMinute = Number(config.get('PLAY_RESOLVE_PER_MINUTE') ?? 20);
    this.statsToken = config.get<string>('STATS_TOKEN') ?? '';
    this.hlsMode = config.get<string>('HLS_MODE') || 'all';
    this.downloadsPerIp = Number(config.get('DOWNLOADS_PER_IP') ?? 3);
  }

  /**
   * Add the torrent, wait for metadata, pick the file and return signed
   * URLs. The player then calls /probe to learn how to play it.
   */
  @Post('resolve')
  @HttpCode(200)
  @UseGuards(OptionalJwtAuthGuard)
  async resolve(@Body() dto: ResolveDto, @Req() req: Request) {
    const user = (req as Request & { user?: { id: string } | null }).user;
    if (this.requireLogin && !user) {
      throw new UnauthorizedException('Log in to watch');
    }
    await rateLimit(
      this.redis,
      `resolve:${user?.id ?? clientIp(req)}`,
      this.resolvePerMinute,
      60,
    );

    const torrent = await this.torrents.getOrAdd(dto.magnet).catch((err) => {
      throw new BadRequestException(
        `Could not open torrent: ${(err as Error).message}`,
      );
    });
    const file = this.torrents.pickFile(
      torrent,
      dto.fileIdx,
      dto.season,
      dto.episode,
    );
    if (!file) throw new NotFoundException('No playable file in torrent');

    const fileIdx = torrent.files.indexOf(file);
    const token = this.tokens.sign(torrent.infoHash);
    return {
      infoHash: torrent.infoHash,
      name: torrent.name,
      fileIdx,
      fileName: file.name,
      fileSize: file.length,
      token,
      files: torrent.files.map((f, i) => ({
        idx: i,
        name: f.name,
        size: f.length,
      })),
    };
  }

  /** Server load (for ops). Needs ?key=STATS_TOKEN, or a local request. */
  @Get('stats')
  stats(@Query('key') key: string | undefined, @Req() req: Request) {
    const local =
      ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
        req.socket.remoteAddress ?? '',
      ) && !req.headers['x-forwarded-for'];
    if (!local && (!this.statsToken || key !== this.statsToken)) {
      throw new ForbiddenException();
    }
    return { torrents: this.torrents.stats(), ffmpeg: this.media.load() };
  }

  /** Live download/playback status for the progress UI. */
  @Get(':infoHash/status')
  status(@Param('infoHash') infoHash: string, @Query('t') t?: string) {
    const torrent = this.authorize(infoHash, t);
    this.torrents.touch(infoHash);
    return {
      progress: torrent.progress,
      downloaded: torrent.downloaded,
      downloadSpeed: torrent.downloadSpeed,
      numPeers: torrent.numPeers,
      lowDisk: this.torrents.lowDisk,
    };
  }

  /**
   * Inspect codecs/duration/audio tracks and decide the playback mode.
   * Uses ffprobe on our own loopback raw URL (seeks with Range requests).
   */
  @Get(':infoHash/:fileIdx/probe')
  async probe(
    @Param('infoHash') infoHash: string,
    @Param('fileIdx', ParseIntPipe) fileIdx: number,
    @Query('t') t?: string,
  ) {
    const torrent = this.authorize(infoHash, t);
    const file = this.file(torrent, fileIdx);
    if (!this.media.available) {
      return {
        duration: 0,
        video: null,
        audio: [],
        mode: /\.(mp4|m4v|webm)$/i.test(file.name) ? 'direct' : 'remux',
        ffmpeg: false,
      };
    }
    const info = await this.media
      .probe(
        `${torrent.infoHash}:${fileIdx}`,
        this.loopbackUrl(torrent.infoHash, fileIdx),
        file.name,
      )
      .catch((err) => {
        this.logger.warn(`probe failed for ${file.name}: ${String(err)}`);
        throw new ServiceUnavailableException(
          'Could not read the video yet (too few peers?). Try again or pick another source.',
        );
      });
    return {
      ...info,
      ffmpeg: true,
      hls: this.hlsMode,
      hlsEfficient: HlsService.efficient(info, file.name),
    };
  }

  /** The file bytes with Range support → native seeking for direct mode. */
  @Get(':infoHash/:fileIdx/raw')
  async raw(
    @Param('infoHash') infoHash: string,
    @Param('fileIdx', ParseIntPipe) fileIdx: number,
    @Query('t') t: string | undefined,
    @Query('dl') dl: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const torrent = this.authorize(infoHash, t);
    const file = this.file(torrent, fileIdx);
    // ?dl=1 → save as a file (download managers can resume with Range).
    if (dl === '1') {
      // only whole-file downloads count (Range requests from players don't)
      if (!req.headers.range || /^bytes=0-$/.test(req.headers.range)) {
        await holdDownloadSlot(
          this.redis,
          clientIp(req),
          this.downloadsPerIp,
          res,
        );
      }
      res.setHeader('Content-Disposition', attachment(file.name));
    }
    this.torrents.touch(infoHash);

    const size = file.length;
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const contentType = MIME[ext] ?? 'application/octet-stream';
    const parsed = req.headers.range
      ? parseRange(req.headers.range, size)
      : null;
    if (parsed === 'unsatisfiable') {
      res.status(416).set('Content-Range', `bytes */${size}`).end();
      return;
    }
    const { start, end } = parsed ?? { start: 0, end: size - 1 };
    res.status(parsed ? 206 : 200).set({
      ...(parsed ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      'Content-Type': contentType,
      'Cache-Control': 'private, max-age=3600',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = this.torrents.createReader(torrent, file, start, end);
    stream.pipe(res);
    const destroy = () => stream.destroy();
    res.on('close', destroy);
    stream.on('error', (err) => {
      this.logger.warn(`stream error: ${(err as Error).message}`);
      destroy();
      res.destroy();
    });
  }

  /**
   * Fragmented-MP4 stream produced by ffmpeg from `start` seconds with the
   * chosen audio track. The player seeks by re-requesting with a new start.
   * Copies the video when it is already H.264, re-encodes otherwise.
   */
  /** Real start time for a live stream requested at ?start= (keyframe). */
  @Get(':infoHash/:fileIdx/seek')
  async seek(
    @Param('infoHash') infoHash: string,
    @Param('fileIdx', ParseIntPipe) fileIdx: number,
    @Query('t') t: string | undefined,
    @Query('start') startQ: string | undefined,
  ) {
    const torrent = this.authorize(infoHash, t);
    const file = this.file(torrent, fileIdx);
    const input = this.loopbackUrl(torrent.infoHash, fileIdx);
    const info = await this.media
      .probe(`${torrent.infoHash}:${fileIdx}`, input, file.name)
      .catch(() => null);
    const start = Math.max(0, Number(startQ) || 0);
    return {
      start: await this.media.seekPoint(
        input,
        start,
        !info || info.mode === 'transcode',
      ),
    };
  }

  /** HLS playlist (VOD) for files that need remux/transcode. */
  @Get(':infoHash/:fileIdx/hls/index.m3u8')
  async hlsPlaylist(
    @Param('infoHash') infoHash: string,
    @Param('fileIdx', ParseIntPipe) fileIdx: number,
    @Query('t') t: string | undefined,
    @Query('audio') audioQ: string | undefined,
    @Res() res: Response,
  ) {
    const torrent = this.authorize(infoHash, t);
    const plan = await this.hlsPlan(torrent, fileIdx);
    const audio = Math.max(0, Number(audioQ) || 0);
    res
      .status(200)
      .type('application/vnd.apple.mpegurl')
      .set('Cache-Control', 'no-store')
      .send(
        this.hls.playlist(plan, audio, `?t=${encodeURIComponent(t ?? '')}`),
      );
  }

  /** One HLS segment (MPEG-TS), produced on demand. */
  @Get(':infoHash/:fileIdx/hls/:audio/:segment')
  async hlsSegment(
    @Param('infoHash') infoHash: string,
    @Param('fileIdx', ParseIntPipe) fileIdx: number,
    @Param('audio', ParseIntPipe) audio: number,
    @Param('segment') segment: string,
    @Query('t') t: string | undefined,
    @Res() res: Response,
  ) {
    const torrent = this.authorize(infoHash, t);
    const m = /^(\d+)\.ts$/.exec(segment);
    if (!m) throw new NotFoundException();
    this.torrents.touch(infoHash);
    const plan = await this.hlsPlan(torrent, fileIdx);
    const file = await this.hls
      .segment(
        `${torrent.infoHash}-${fileIdx}`,
        audio,
        Number(m[1]),
        plan,
        this.loopbackUrl(torrent.infoHash, fileIdx),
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

  private async hlsPlan(torrent: WtTorrent, fileIdx: number) {
    const file = this.file(torrent, fileIdx);
    const input = this.loopbackUrl(torrent.infoHash, fileIdx);
    const info = await this.media
      .probe(`${torrent.infoHash}:${fileIdx}`, input, file.name)
      .catch(() => {
        throw new ServiceUnavailableException(
          'Could not read the video yet. Try again shortly.',
        );
      });
    const readRange = async (start: number, end: number) => {
      const r = await fetch(input, {
        headers: { Range: `bytes=${start}-${end}` },
      });
      if (!r.ok) throw new Error(`range ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    };
    return this.hls.plan(
      `${torrent.infoHash}-${fileIdx}`,
      info,
      file.name,
      readRange,
      file.length,
    );
  }

  @Get(':infoHash/:fileIdx/live')
  async live(
    @Param('infoHash') infoHash: string,
    @Param('fileIdx', ParseIntPipe) fileIdx: number,
    @Query('t') t: string | undefined,
    @Query('start') startQ: string | undefined,
    @Query('audio') audioQ: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const torrent = this.authorize(infoHash, t);
    const file = this.file(torrent, fileIdx);
    if (!this.media.available) {
      throw new ServiceUnavailableException('Conversion is not available');
    }
    this.torrents.touch(infoHash);
    const input = this.loopbackUrl(torrent.infoHash, fileIdx);
    const info = await this.media
      .probe(`${torrent.infoHash}:${fileIdx}`, input, file.name)
      .catch(() => null);
    const reencode = !info || info.mode === 'transcode';
    if (!this.media.canStart(reencode)) {
      throw new ServiceUnavailableException(
        'The server is busy converting other videos. Please pick an H.264 (x264) source or try again shortly.',
      );
    }

    const start = Math.max(0, Number(startQ) || 0);
    const audio = Math.max(0, Number(audioQ) || 0);
    const proc = this.media.start(input, { start, audio, reencode });
    res.status(200).set({
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store',
      'X-Content-Start': String(start),
    });
    proc.stdout!.pipe(res);
    const kill = () => proc.kill('SIGKILL');
    req.on('close', kill);
    res.on('close', kill);
    proc.on('close', () => {
      if (!res.writableEnded) res.end();
    });
  }

  // ---- helpers ----

  private authorize(infoHash: string, token: string | undefined): WtTorrent {
    if (!this.tokens.verify(infoHash, token)) {
      throw new ForbiddenException('Invalid or expired play token');
    }
    const torrent = this.torrents.getTorrent(infoHash);
    if (!torrent) {
      throw new NotFoundException('Torrent not active — resolve it again');
    }
    return torrent;
  }

  private file(torrent: WtTorrent, fileIdx: number): WtFile {
    const file = torrent.files[fileIdx];
    if (!file) throw new NotFoundException('File index out of range');
    return file;
  }

  private loopbackUrl(infoHash: string, fileIdx: number): string {
    const token = this.tokens.sign(infoHash);
    return `http://127.0.0.1:${this.port}/api/play/${infoHash}/${fileIdx}/raw?t=${token}`;
  }
}
