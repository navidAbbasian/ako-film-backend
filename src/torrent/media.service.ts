import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn, spawnSync, type ChildProcess } from 'child_process';

/** Codecs every modern browser decodes in an MP4/WebM <video>. */
const BROWSER_VIDEO = ['h264', 'vp8', 'vp9', 'av1'];
const BROWSER_AUDIO = ['aac', 'mp3', 'opus', 'vorbis', 'flac'];
const DIRECT_CONTAINER = /\.(mp4|m4v|mov|webm)$/i;

export interface AudioTrack {
  index: number; // n-th audio stream (ffmpeg 0:a:n)
  codec: string;
  channels: number;
  lang: string;
  title: string;
}

export interface ProbeResult {
  duration: number;
  video: {
    codec: string;
    width: number;
    height: number;
    tenBit: boolean;
  } | null;
  audio: AudioTrack[];
  /**
   * direct    — the browser plays the file bytes as-is (Range/seek native)
   * remux     — video is browser-safe, only container/audio is converted (cheap)
   * transcode — video must be re-encoded to H.264 (CPU heavy)
   */
  mode: 'direct' | 'remux' | 'transcode';
}

/**
 * ffprobe/ffmpeg wrapper. Input is always our own loopback HTTP URL for the
 * torrent file, so ffmpeg can seek with Range requests (-ss before -i)
 * instead of reading the whole file from the start.
 */
@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);
  private readonly ffmpeg: string;
  private readonly ffprobe: string;
  readonly available: boolean;
  private readonly maxTranscodes: number;
  private readonly maxRemuxes: number;
  private readonly maxHeight: number;
  private readonly preset: string;
  private readonly probeCache = new Map<string, Promise<ProbeResult>>();
  private transcodes = 0;
  private remuxes = 0;

  constructor(config: ConfigService) {
    this.ffmpeg = config.get<string>('FFMPEG_PATH') || 'ffmpeg';
    this.ffprobe = config.get<string>('FFPROBE_PATH') || 'ffprobe';
    this.available =
      spawnSync(this.ffmpeg, ['-version']).status === 0 &&
      spawnSync(this.ffprobe, ['-version']).status === 0;
    if (!this.available) {
      this.logger.warn('ffmpeg/ffprobe not found — only MP4/WebM will play');
    }
    this.maxTranscodes = Number(config.get('FFMPEG_MAX_TRANSCODES')) || 3;
    this.maxRemuxes = Number(config.get('FFMPEG_MAX_REMUXES')) || 30;
    this.maxHeight = Number(config.get('TRANSCODE_MAX_HEIGHT')) || 1080;
    this.preset = config.get<string>('TRANSCODE_PRESET') || 'veryfast';
  }

  /** Decide how a file has to be served, given its name and its streams. */
  static decideMode(
    fileName: string,
    video: ProbeResult['video'],
    audio: AudioTrack[],
  ): ProbeResult['mode'] {
    const videoOk =
      !!video &&
      BROWSER_VIDEO.includes(video.codec) &&
      !(video.codec === 'h264' && video.tenBit);
    const audioOk = !audio.length || BROWSER_AUDIO.includes(audio[0].codec);
    if (!videoOk) return 'transcode';
    if (DIRECT_CONTAINER.test(fileName) && audioOk) return 'direct';
    return 'remux';
  }

  probe(
    key: string,
    inputUrl: string,
    fileName: string,
    inputArgs: string[] = [],
  ): Promise<ProbeResult> {
    const hit = this.probeCache.get(key);
    if (hit) return hit;

    const p = new Promise<ProbeResult>((resolve, reject) => {
      const proc = spawn(this.ffprobe, [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        ...inputArgs,
        inputUrl,
      ]);
      let out = '';
      proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
      proc.on('error', reject);
      const timer = setTimeout(() => proc.kill('SIGKILL'), 120_000);
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) return reject(new Error('ffprobe failed'));
        try {
          const j = JSON.parse(out) as RawProbe;
          const v = j.streams.find((s) => s.codec_type === 'video');
          const audio = j.streams
            .filter((s) => s.codec_type === 'audio')
            .map((s, i) => ({
              index: i,
              codec: s.codec_name ?? '',
              channels: s.channels ?? 2,
              lang: s.tags?.language ?? '',
              title: s.tags?.title ?? '',
            }));
          const video = v
            ? {
                codec: v.codec_name ?? '',
                width: v.width ?? 0,
                height: v.height ?? 0,
                tenBit: /10/.test(v.pix_fmt ?? ''),
              }
            : null;
          resolve({
            duration: Number(j.format?.duration) || 0,
            video,
            audio,
            mode: MediaService.decideMode(fileName, video, audio),
          });
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
    p.catch(() => this.probeCache.delete(key));
    this.probeCache.set(key, p);
    if (this.probeCache.size > 200) {
      this.probeCache.delete(this.probeCache.keys().next().value!);
    }
    return p;
  }

  /**
   * Where a live stream requested at `t` will really start.
   * Re-encoding is frame-accurate (→ t). With copied video ffmpeg can only
   * start at a keyframe, and which one depends on the container's index —
   * so we ask ffmpeg itself: the same seek, stopping after the first video
   * packet, and read that packet's timestamp.
   */
  async seekPoint(
    inputUrl: string,
    t: number,
    reencode: boolean,
    inputArgs: string[] = [],
  ): Promise<number> {
    if (reencode || t <= 0) return Math.max(0, t);
    return new Promise<number>((resolve) => {
      const proc = spawn(this.ffmpeg, [
        '-v',
        'error',
        '-noaccurate_seek',
        '-ss',
        String(t),
        ...inputArgs,
        '-i',
        inputUrl,
        '-map',
        '0:v:0',
        '-c',
        'copy',
        '-frames:v',
        '1',
        '-copyts',
        '-f',
        'framecrc',
        '-',
      ]);
      let out = '';
      proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
      const timer = setTimeout(() => proc.kill('SIGKILL'), 30_000);
      proc.on('close', () => {
        clearTimeout(timer);
        resolve(MediaService.parseFirstPts(out) ?? t);
      });
      proc.on('error', () => resolve(t));
    });
  }

  /** framecrc output → first packet time in seconds (null if unparsable). */
  static parseFirstPts(framecrc: string): number | null {
    const tb = /^#tb 0: (\d+)\/(\d+)/m.exec(framecrc);
    const pkt = framecrc.split('\n').find((l) => /^\s*0\s*,/.test(l));
    if (!tb || !pkt) return null;
    const pts = Number(pkt.split(',')[2]);
    const sec = (pts * Number(tb[1])) / Number(tb[2]);
    return Number.isFinite(sec) && sec >= 0 ? sec : null;
  }

  /** Whether a new job of this kind may start (server-wide CPU guard). */
  canStart(reencode: boolean): boolean {
    return reencode
      ? this.transcodes < this.maxTranscodes
      : this.remuxes < this.maxRemuxes;
  }

  load() {
    return {
      transcodes: this.transcodes,
      maxTranscodes: this.maxTranscodes,
      remuxes: this.remuxes,
      maxRemuxes: this.maxRemuxes,
    };
  }

  /**
   * Start ffmpeg producing fragmented MP4 (H.264/AAC) on stdout, beginning
   * at `start` seconds with the chosen audio track. Video is copied when
   * already browser-safe; otherwise re-encoded and capped at maxHeight.
   */
  start(
    inputUrl: string,
    opts: { start: number; audio: number; reencode: boolean },
    inputArgs: string[] = [],
  ): ChildProcess {
    const { reencode } = opts;
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      // With copied video the output can only start at a keyframe; without
      // this, audio starts exactly at -ss while video starts at the earlier
      // keyframe → audio/video out of sync by up to a GOP after each seek.
      // (seekPoint() gives the player the real keyframe time.)
      ...(reencode ? [] : ['-noaccurate_seek']),
      '-ss',
      String(Math.max(0, opts.start)),
      ...inputArgs,
      '-i',
      inputUrl,
      '-map',
      '0:v:0',
      '-map',
      `0:a:${Math.max(0, opts.audio)}?`,
      ...this.videoArgs(reencode),
      ...(reencode ? ['-g', '48'] : []),
      ...this.audioArgs(),
      '-sn',
      '-dn',
      '-f',
      'mp4',
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      'pipe:1',
    ];
    return this.spawnTracked(args, reencode);
  }

  /** Video encoder arguments: H.264 capped at maxHeight, or copy. */
  videoArgs(reencode: boolean): string[] {
    return reencode
      ? [
          '-c:v',
          'libx264',
          '-preset',
          this.preset,
          '-crf',
          '23',
          '-pix_fmt',
          'yuv420p',
          '-vf',
          `scale=-2:'min(${this.maxHeight},ih)'`,
        ]
      : ['-c:v', 'copy'];
  }

  /** Stereo AAC — plays everywhere. */
  audioArgs(): string[] {
    return ['-c:a', 'aac', '-ac', '2', '-b:a', '160k'];
  }

  get ffmpegPath(): string {
    return this.ffmpeg;
  }

  /** Spawn ffmpeg and count it against the server-wide job limits. */
  spawnTracked(args: string[], reencode: boolean): ChildProcess {
    const proc = spawn(this.ffmpeg, args);
    if (reencode) this.transcodes++;
    else this.remuxes++;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (reencode) this.transcodes--;
      else this.remuxes--;
    };
    proc.on('close', finish);
    proc.on('error', (err) => {
      this.logger.error(`ffmpeg failed: ${err.message}`);
      finish();
    });
    proc.stderr?.on('data', (d: Buffer) => {
      const line = d.toString().trim();
      if (line) this.logger.debug(`[ffmpeg] ${line}`);
    });
    return proc;
  }
}

interface RawProbe {
  format?: { duration?: string };
  streams: {
    codec_type: string;
    codec_name?: string;
    width?: number;
    height?: number;
    pix_fmt?: string;
    channels?: number;
    tags?: { language?: string; title?: string };
  }[];
}
