import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ChildProcess } from 'child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'fs';
import { join } from 'path';
import { MediaService, type ProbeResult } from './media.service';
import {
  keyframeSegments,
  readMkvKeyframes,
  uniformSegments,
  type RangeReader,
} from './mkv-cues';

const TARGET = 6; // seconds per segment (Apple recommends ~6)
const LOOKAHEAD = 4; // a request this far past the job's progress just waits
const SEG_TIMEOUT_MS = 90_000;
/** Stop converting this many segments ahead of the viewer (CPU/disk). */
const MAX_AHEAD = 15;

export interface HlsPlan {
  /** Segment start times (s); the last one ends at `duration`. */
  starts: number[];
  duration: number;
  /** Copy video (cut at real keyframes) or re-encode (forced 6 s grid). */
  reencode: boolean;
}

interface Job {
  proc: ChildProcess;
  first: number; // first segment index this job produces
  produced: number; // highest finished index so far (first-1 = none)
  dir: string;
  listFile: string;
  done: boolean;
}

interface Stream {
  key: string; // `${fileKey}:a${audio}`
  dir: string;
  plan: HlsPlan;
  input: string;
  inputArgs: string[];
  audio: number;
  ready: Set<number>;
  lastRequested: number;
  job?: Job;
  lastUsed: number;
}

/**
 * On-demand HLS (VOD playlist + MPEG-TS segments) for files the browser
 * can't play directly. Segments are produced by one ffmpeg job per
 * stream, starting where the viewer is; a request far from the running
 * job restarts it there (a seek). Finished segments are kept on disk, so
 * seeking back — or a second viewer — is instant.
 *
 * Timestamps are absolute (-copyts), so segments from different jobs line
 * up on one timeline.
 */
@Injectable()
export class HlsService implements OnModuleDestroy {
  private readonly logger = new Logger(HlsService.name);
  private readonly root: string;
  private readonly keepMs: number;
  private readonly streams = new Map<string, Stream>();
  private readonly plans = new Map<string, Promise<HlsPlan>>();
  private readonly sweepTimer: NodeJS.Timeout;
  private readonly throttleTimer: NodeJS.Timeout;

  constructor(
    private readonly media: MediaService,
    config: ConfigService,
  ) {
    this.root =
      config.get<string>('HLS_PATH') ||
      join(
        config.get<string>('TORRENT_DATA_PATH') ||
          join(process.cwd(), 'data', 'torrents'),
        '..',
        'hls',
      );
    this.keepMs = (Number(config.get('HLS_KEEP_MINUTES')) || 30) * 60_000;
    rmSync(this.root, { recursive: true, force: true });
    mkdirSync(this.root, { recursive: true });
    this.sweepTimer = setInterval(() => this.sweep(), 60_000);
    this.sweepTimer.unref();
    this.throttleTimer = setInterval(() => this.throttle(), 2000);
    this.throttleTimer.unref();
  }

  /**
   * A job far ahead of what the viewer asked for is only burning CPU (and
   * the viewer may never get there): stop it. A later request restarts it
   * from the first missing segment.
   */
  private throttle() {
    for (const s of this.streams.values()) {
      const job = s.job;
      if (!job || job.done) continue;
      this.collect(s, job);
      if (job.produced > s.lastRequested + MAX_AHEAD) job.proc.kill('SIGKILL');
    }
  }

  onModuleDestroy() {
    clearInterval(this.sweepTimer);
    clearInterval(this.throttleTimer);
    for (const s of this.streams.values()) s.job?.proc.kill('SIGKILL');
  }

  /**
   * Is HLS as cheap as the progressive stream for this file? True when
   * both must re-encode anyway, or when HLS can copy the video too (H.264
   * in MKV → cut at the index keyframes). An MP4 that only needs its audio
   * converted is cheaper progressively (video copied), so not efficient.
   */
  static efficient(info: ProbeResult, fileName: string): boolean {
    if (info.mode === 'transcode') return true;
    if (info.mode === 'direct') return false;
    return (
      info.video?.codec === 'h264' &&
      !info.video.tenBit &&
      /\.mkv$/i.test(fileName)
    );
  }

  /**
   * Segment layout for a file. Copied video needs the real keyframes
   * (MKV index); without them — or for codecs HLS can't carry as-is —
   * we re-encode on a fixed grid.
   */
  plan(
    fileKey: string,
    info: ProbeResult,
    fileName: string,
    readRange: RangeReader,
    fileSize: number,
  ): Promise<HlsPlan> {
    const hit = this.plans.get(fileKey);
    if (hit) return hit;
    const p = (async (): Promise<HlsPlan> => {
      const duration = info.duration;
      const copyable =
        info.mode !== 'transcode' &&
        info.video?.codec === 'h264' &&
        !info.video.tenBit;
      if (copyable && /\.mkv$/i.test(fileName) && fileSize > 0) {
        const kf = await readMkvKeyframes(readRange, fileSize).catch(
          (err: Error) => {
            this.logger.warn(
              `MKV index unreadable for ${fileName}: ${err.message}`,
            );
            return null;
          },
        );
        if (kf) {
          return {
            starts: keyframeSegments(kf, duration, TARGET),
            duration,
            reencode: false,
          };
        }
      }
      return {
        starts: uniformSegments(duration),
        duration,
        reencode: true,
      };
    })();
    p.catch(() => this.plans.delete(fileKey));
    this.plans.set(fileKey, p);
    if (this.plans.size > 200)
      this.plans.delete(this.plans.keys().next().value!);
    return p;
  }

  /** VOD playlist; segment URIs are relative and carry the play token. */
  playlist(plan: HlsPlan, audio: number, query: string): string {
    const { starts, duration } = plan;
    const lens = starts.map(
      (s, i) => (i + 1 < starts.length ? starts[i + 1] : duration) - s,
    );
    const target = Math.ceil(Math.max(...lens, TARGET));
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${target}`,
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXT-X-INDEPENDENT-SEGMENTS',
    ];
    lens.forEach((len, i) => {
      lines.push(`#EXTINF:${len.toFixed(3)},`, `${audio}/${i}.ts${query}`);
    });
    lines.push('#EXT-X-ENDLIST', '');
    return lines.join('\n');
  }

  /**
   * Path of segment `index` once it exists — starting or restarting the
   * ffmpeg job as needed. Throws 'busy' when the server can't take
   * another conversion.
   */
  async segment(
    fileKey: string,
    audio: number,
    index: number,
    plan: HlsPlan,
    input: string,
    inputArgs: string[] = [],
  ): Promise<string> {
    if (index < 0 || index >= plan.starts.length)
      throw new Error('No such segment');
    const key = `${fileKey}:a${audio}`;
    let s = this.streams.get(key);
    if (!s) {
      const dir = join(this.root, key.replace(/[^a-zA-Z0-9_-]/g, '_'));
      mkdirSync(dir, { recursive: true });
      s = {
        key,
        dir,
        plan,
        input,
        inputArgs,
        audio,
        ready: new Set(),
        lastRequested: index,
        lastUsed: Date.now(),
      };
      this.streams.set(key, s);
    }
    s.lastUsed = Date.now();
    s.lastRequested = index;
    s.input = input; // tokens in loopback URLs expire; keep the freshest
    const file = join(s.dir, `${index}.ts`);
    if (s.ready.has(index)) return file;

    const job = s.job;
    const inRange =
      job &&
      !job.done &&
      index >= job.first &&
      index <= job.produced + LOOKAHEAD;
    if (!inRange) this.startJob(s, index);
    return this.waitFor(s, index, file);
  }

  private startJob(s: Stream, first: number) {
    if (s.job && !s.job.done) s.job.proc.kill('SIGKILL');
    const { starts, reencode } = s.plan;
    if (!this.media.canStart(reencode)) throw new Error('busy');

    const t0 = starts[first];
    // Copied video: land exactly on the keyframe t0 (a hair after it, so
    // the demuxer doesn't pick the previous one). Re-encode: frame-exact.
    const next =
      first + 1 < starts.length ? starts[first + 1] : s.plan.duration;
    const ss = reencode ? t0 : t0 + Math.min(0.25, (next - t0) / 2);
    // Stop at the first segment we already have — never rewrite a file
    // that may be being sent to a viewer right now.
    const nextReady = [...s.ready]
      .filter((i) => i > first)
      .sort((x, y) => x - y)[0];
    const stopAt = nextReady ?? Math.min(starts.length, first + 600);
    const later = starts.slice(first + 1, stopAt);
    // end of the input to read, measured from the seek point (-copyts makes
    // an output-side -t compare absolute times, so it must be an input option)
    const stopTime = nextReady != null ? starts[nextReady] : null;
    const listFile = join(s.dir, `list-${first}-${Date.now()}.csv`);

    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      ...(reencode ? [] : ['-noaccurate_seek']),
      '-ss',
      ss.toFixed(3),
      ...(stopTime != null ? ['-t', (stopTime - ss).toFixed(3)] : []),
      ...s.inputArgs,
      '-i',
      s.input,
      '-map',
      '0:v:0',
      '-map',
      `0:a:${s.audio}?`,
      ...this.media.videoArgs(reencode),
      ...(reencode
        ? [
            '-force_key_frames',
            [t0, ...later].map((t) => t.toFixed(3)).join(','),
          ]
        : []),
      ...this.media.audioArgs(),
      '-sn',
      '-dn',
      '-copyts',
      '-muxdelay',
      '0',
      '-f',
      'segment',
      '-segment_format',
      'mpegts',
      // split points are relative to the first output timestamp (= t0)
      ...(later.length
        ? ['-segment_times', later.map((t) => (t - t0).toFixed(3)).join(',')]
        : []),
      '-segment_start_number',
      String(first),
      '-segment_list',
      listFile,
      '-segment_list_type',
      'csv',
      '-reset_timestamps',
      '0',
      join(s.dir, '%d.ts'),
    ];
    const proc = this.media.spawnTracked(args, reencode);
    const job: Job = {
      proc,
      first,
      produced: first - 1,
      dir: s.dir,
      listFile,
      done: false,
    };
    s.job = job;
    proc.on('close', () => {
      job.done = true;
      this.collect(s, job);
    });
    this.logger.debug(
      `HLS job ${s.key} from segment ${first} (${reencode ? 'transcode' : 'copy'})`,
    );
  }

  /** Read the job's segment list: every line is a finished segment. */
  private collect(s: Stream, job: Job) {
    if (!existsSync(job.listFile)) return;
    const n = readFileSync(job.listFile, 'utf8')
      .split('\n')
      .filter(Boolean).length;
    for (let i = 0; i < n; i++) {
      const idx = job.first + i;
      if (s.ready.has(idx)) continue;
      // never hand out an empty/broken segment
      try {
        if (statSync(join(s.dir, `${idx}.ts`)).size > 1024) s.ready.add(idx);
      } catch {
        /* not there */
      }
    }
    job.produced = Math.max(job.produced, job.first + n - 1);
  }

  private waitFor(s: Stream, index: number, file: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const job = s.job;
        if (job) this.collect(s, job);
        if (s.ready.has(index)) return resolve(file);
        // a newer seek restarted the job past this segment → give up now
        if (job && !job.done && index < job.first)
          return reject(new Error('superseded'));
        if (job?.done && !s.ready.has(index)) {
          // job ended without producing it (error or superseded)
          if (job.first > index || job.produced < index) {
            return reject(new Error('Segment could not be produced'));
          }
        }
        if (Date.now() - started > SEG_TIMEOUT_MS)
          return reject(new Error('Segment timed out'));
        setTimeout(tick, 250);
      };
      tick();
    });
  }

  /** Drop idle streams: kill their job and delete their segments. */
  private sweep() {
    const now = Date.now();
    for (const [key, s] of this.streams) {
      if (s.job && !s.job.done && now - s.lastUsed > 90_000)
        s.job.proc.kill('SIGKILL');
      if (now - s.lastUsed > this.keepMs) {
        rmSync(s.dir, { recursive: true, force: true });
        this.streams.delete(key);
      }
    }
    // stray folders from streams we no longer track
    for (const name of existsSync(this.root) ? readdirSync(this.root) : []) {
      const p = join(this.root, name);
      try {
        if (
          ![...this.streams.values()].some((s) => s.dir === p) &&
          now - statSync(p).mtimeMs > this.keepMs
        ) {
          rmSync(p, { recursive: true, force: true });
        }
      } catch {
        /* gone */
      }
    }
  }
}
