import { Injectable } from '@nestjs/common';
import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from 'prom-client';
import { TorrentService } from '../torrent/torrent.service';
import { MediaService } from '../torrent/media.service';

/**
 * Prometheus metrics for the API (scraped by Prometheus at /api/metrics).
 * HTTP traffic is recorded by the interceptor below; engine state (torrents,
 * ffmpeg jobs) is collected at scrape time so gauges are always current.
 */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  readonly httpRequests: Counter<'method' | 'route' | 'status'>;
  readonly httpDuration: Histogram<'method' | 'route'>;
  readonly clientErrors: Counter<'source'>;
  readonly adEvents: Counter<'type'>;
  private readonly torrentsActive: Gauge;
  private readonly torrentsMax: Gauge;
  private readonly torrentPeers: Gauge;
  private readonly torrentDownload: Gauge;
  private readonly torrentUpload: Gauge;
  private readonly ffmpegJobs: Gauge<'kind'>;
  private readonly ffmpegMax: Gauge<'kind'>;

  constructor(torrents: TorrentService, media: MediaService) {
    collectDefaultMetrics({ register: this.registry });
    this.httpRequests = new Counter({
      name: 'ako_http_requests_total',
      help: 'HTTP requests by method, route and status',
      labelNames: ['method', 'route', 'status'] as const,
      registers: [this.registry],
    });
    this.clientErrors = new Counter({
      name: 'ako_client_errors_total',
      help: "Errors reported by users' browsers (window.onerror, player failures)",
      labelNames: ['source'] as const,
      registers: [this.registry],
    });
    this.adEvents = new Counter({
      name: 'ako_ad_events_total',
      help: 'Ad events reported by players (impression, click, skip, complete)',
      labelNames: ['type'] as const,
      registers: [this.registry],
    });
    this.httpDuration = new Histogram({
      name: 'ako_http_request_duration_seconds',
      help: 'HTTP request duration in seconds',
      labelNames: ['method', 'route'] as const,
      buckets: [
        0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 3, 10, 30, 60, 300,
      ],
      registers: [this.registry],
    });
    const collect = <T extends string>(
      name: string,
      help: string,
      labels: T[] | undefined,
      fn: () => Record<string | number, number> | number,
    ) =>
      new Gauge({
        name,
        help,
        labelNames: labels ?? [],
        registers: [this.registry],
        collect(this: Gauge<T>) {
          const v = fn();
          if (typeof v === 'number') {
            this.set(v);
          } else {
            for (const [k, val] of Object.entries(v))
              this.set({ [labels![0]]: k } as never, val);
          }
        },
      });
    this.torrentsActive = collect(
      'ako_torrents_active',
      'Torrents currently open on the engine',
      undefined,
      () => torrents.stats().active,
    );
    this.torrentsMax = collect(
      'ako_torrents_max',
      'Configured maximum of active torrents',
      undefined,
      () => torrents.stats().maxActive,
    );
    this.torrentPeers = collect(
      'ako_torrent_peers',
      'Connected peers across active torrents',
      undefined,
      () => torrents.stats().torrents.reduce((s, t) => s + t.peers, 0),
    );
    this.torrentDownload = collect(
      'ako_torrent_download_bytes_per_second',
      'Current download speed across active torrents',
      undefined,
      () => torrents.stats().torrents.reduce((s, t) => s + t.downloadSpeed, 0),
    );
    this.torrentUpload = collect(
      'ako_torrent_upload_bytes_per_second',
      'Current upload speed across active torrents',
      undefined,
      () => torrents.stats().torrents.reduce((s, t) => s + t.uploadSpeed, 0),
    );
    this.ffmpegJobs = collect(
      'ako_ffmpeg_jobs',
      'ffmpeg jobs running now',
      ['kind'] as const,
      () => ({
        transcode: media.load().transcodes,
        remux: media.load().remuxes,
      }),
    );
    this.ffmpegMax = collect(
      'ako_ffmpeg_jobs_max',
      'Configured concurrent ffmpeg jobs',
      ['kind'] as const,
      () => ({
        transcode: media.load().maxTranscodes,
        remux: media.load().maxRemuxes,
      }),
    );
    void this.torrentsActive;
    void this.torrentsMax;
    void this.torrentPeers;
    void this.torrentDownload;
    void this.torrentUpload;
    void this.ffmpegJobs;
    void this.ffmpegMax;
  }

  observeAdEvent(type: string) {
    this.adEvents.inc({ type });
  }

  observeClientError(source: string) {
    this.clientErrors.inc({ source });
  }

  observeHttp(method: string, route: string, status: number, seconds: number) {
    this.httpRequests.inc({ method, route, status: String(status) });
    this.httpDuration.observe({ method, route }, seconds);
  }

  metrics(): Promise<string> {
    return this.registry.metrics();
  }
}
