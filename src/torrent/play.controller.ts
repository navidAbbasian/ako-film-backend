import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Logger,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { spawn } from 'child_process';
import { TorrentService } from './torrent.service';
import { ResolveDto } from './play.dto';
import type { WtFile } from './webtorrent.types';

// Containers a browser can play directly (with a compatible codec inside).
const DIRECT_EXT = /\.(mp4|m4v|mov|webm)$/i;

@Controller('play')
export class PlayController {
  private readonly logger = new Logger(PlayController.name);

  constructor(private readonly torrents: TorrentService) {}

  /**
   * Add the torrent, wait for metadata, and report the playable file.
   * The web player then points its <video> at the stream URL below.
   */
  @Post('resolve')
  async resolve(@Body() dto: ResolveDto) {
    const torrent = await this.torrents.getOrAdd(dto.magnet).catch((err) => {
      throw new BadRequestException(
        `Could not open torrent: ${(err as Error).message}`,
      );
    });
    const file = this.torrents.pickFile(torrent, dto.fileIdx);
    if (!file) throw new NotFoundException('No playable file in torrent');

    const fileIdx = torrent.files.indexOf(file);
    return {
      infoHash: torrent.infoHash,
      name: torrent.name,
      fileIdx,
      fileName: file.name,
      fileSize: file.length,
      mode: DIRECT_EXT.test(file.name) ? 'direct' : 'remux',
      files: torrent.files.map((f, i) => ({
        idx: i,
        name: f.name,
        size: f.length,
      })),
    };
  }

  /** Live download/playback status for the progress UI. */
  @Get(':infoHash/status')
  status(@Param('infoHash') infoHash: string) {
    const torrent = this.torrents.getTorrent(infoHash);
    if (!torrent) throw new NotFoundException('Torrent not active');
    this.torrents.touch(infoHash);
    return {
      progress: torrent.progress,
      downloaded: torrent.downloaded,
      downloadSpeed: torrent.downloadSpeed,
      numPeers: torrent.numPeers,
    };
  }

  /** Stream the file — Range/seek for direct, ffmpeg remux for MKV/AVI. */
  @Get(':infoHash/:fileIdx')
  stream(
    @Param('infoHash') infoHash: string,
    @Param('fileIdx', ParseIntPipe) fileIdx: number,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const torrent = this.torrents.getTorrent(infoHash);
    if (!torrent) throw new NotFoundException('Torrent not active — resolve first');
    const file = torrent.files[fileIdx];
    if (!file) throw new NotFoundException('File index out of range');
    this.torrents.touch(infoHash);

    if (DIRECT_EXT.test(file.name)) {
      this.streamDirect(file, req, res);
    } else {
      this.streamRemux(file, req, res);
    }
  }

  /** Byte-range streaming → native seek in the browser. */
  private streamDirect(file: WtFile, req: Request, res: Response) {
    const size = file.length;
    const range = req.headers.range;
    const contentType = file.name.match(/\.webm$/i)
      ? 'video/webm'
      : 'video/mp4';

    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      const start = match && match[1] ? parseInt(match[1], 10) : 0;
      const end = match && match[2] ? parseInt(match[2], 10) : size - 1;
      if (start >= size || end >= size) {
        res.status(416).set('Content-Range', `bytes */${size}`).end();
        return;
      }
      res.status(206).set({
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': contentType,
      });
      this.pipe(file.createReadStream({ start, end }), res, req);
    } else {
      res.status(200).set({
        'Content-Length': size,
        'Accept-Ranges': 'bytes',
        'Content-Type': contentType,
      });
      this.pipe(file.createReadStream(), res, req);
    }
  }

  /**
   * Remux MKV/AVI → fragmented MP4 on the fly (no re-encode, light on CPU).
   * Forward playback works; full seek on remuxed files lands with HLS later.
   */
  private streamRemux(file: WtFile, req: Request, res: Response) {
    res.status(200).set({
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store',
    });

    const input = file.createReadStream();
    const ff = spawn('ffmpeg', [
      '-i', 'pipe:0',
      '-c', 'copy',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4',
      'pipe:1',
    ]);

    input.pipe(ff.stdin);
    ff.stdout.pipe(res);
    ff.stderr.on('data', () => {}); // swallow ffmpeg progress noise

    const cleanup = () => {
      (input as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
      ff.kill('SIGKILL');
    };
    ff.stdin.on('error', () => cleanup());
    req.on('close', cleanup);
    ff.on('error', (err) => {
      this.logger.error(`ffmpeg failed: ${err.message}`);
      if (!res.headersSent) res.status(500).end();
    });
  }

  private pipe(
    stream: NodeJS.ReadableStream,
    res: Response,
    req: Request,
  ) {
    stream.pipe(res);
    const destroy = () =>
      (stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
    req.on('close', destroy);
    stream.on('error', (err) => {
      this.logger.warn(`stream error: ${(err as Error).message}`);
      destroy();
    });
  }
}
