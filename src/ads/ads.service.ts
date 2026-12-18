import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import type Redis from 'ioredis';
import { Repository } from 'typeorm';
import {
  Ad,
  AdSettings,
  type PublicAd,
  type PublicAdSettings,
} from './ad.entity';
import { CreateAdDto, UpdateAdDto, UpdateAdSettingsDto } from './ads.dto';
import { REDIS_CLIENT } from '../redis/redis.module';

export type AdKind = 'preroll' | 'banner';
export type AdEvent = 'impression' | 'click' | 'skip' | 'complete';
const CACHE_TTL = 60;

@Injectable()
export class AdsService implements OnModuleInit {
  private readonly logger = new Logger(AdsService.name);

  constructor(
    @InjectRepository(Ad) private readonly ads: Repository<Ad>,
    @InjectRepository(AdSettings)
    private readonly settingsRepo: Repository<AdSettings>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    // Demo ads for development so the feature can be tried without an admin UI.
    if (this.config.get<string>('ADS_SEED') === 'true') {
      void this.seedDemo().catch((err: Error) =>
        this.logger.warn(`ad seed skipped: ${err.message}`),
      );
    }
  }

  private cacheKey(kind: AdKind) {
    return `ads:active:${kind}`;
  }

  private settingsKey() {
    return 'ads:settings';
  }

  private async invalidate() {
    await this.redis
      .del(
        this.cacheKey('preroll'),
        this.cacheKey('banner'),
        this.settingsKey(),
      )
      .catch(() => undefined);
  }

  private toPublicSettings(s: AdSettings): PublicAdSettings {
    return {
      prerollEnabled: s.prerollEnabled,
      bannersEnabled: s.squareBannersEnabled || s.rectangleBannersEnabled,
      squareBannersEnabled: s.squareBannersEnabled,
      rectangleBannersEnabled: s.rectangleBannersEnabled,
      bannerIntervalMinutes: s.bannerIntervalMinutes,
      bannerDurationSeconds: s.bannerDurationSeconds,
    };
  }

  /** Global ad settings (row id = 1, created on first read). */
  async settings(): Promise<AdSettings> {
    let row = await this.settingsRepo.findOne({ where: { id: 1 } });
    if (!row) {
      row = await this.settingsRepo.save(
        this.settingsRepo.create({
          id: 1,
          prerollEnabled: true,
          bannersEnabled: true,
          squareBannersEnabled: true,
          rectangleBannersEnabled: true,
          bannerIntervalMinutes: 0,
          bannerDurationSeconds: 0,
        }),
      );
    }
    return row;
  }

  async publicSettings(): Promise<PublicAdSettings> {
    const cached = await this.redis.get(this.settingsKey()).catch(() => null);
    if (cached) return JSON.parse(cached) as PublicAdSettings;
    const out = this.toPublicSettings(await this.settings());
    await this.redis
      .set(this.settingsKey(), JSON.stringify(out), 'EX', CACHE_TTL)
      .catch(() => undefined);
    return out;
  }

  async updateSettings(dto: UpdateAdSettingsDto): Promise<AdSettings> {
    const row = await this.settings();
    for (const [k, v] of Object.entries(dto)) {
      if (v !== undefined) (row as unknown as Record<string, unknown>)[k] = v;
    }
    row.bannersEnabled =
      row.squareBannersEnabled || row.rectangleBannersEnabled;
    const saved = await this.settingsRepo.save(row);
    await this.invalidate();
    return saved;
  }

  private toPublic(ad: Ad): PublicAd {
    return {
      id: ad.id,
      kind: ad.kind,
      title: ad.title,
      videoUrl: ad.kind === 'preroll' ? ad.videoUrl : null,
      imageUrl: ad.kind === 'banner' ? ad.imageUrl : null,
      linkUrl: ad.linkUrl,
      placement: ad.kind === 'banner' ? ad.placement : null,
      skipAfterSeconds: ad.kind === 'preroll' ? ad.skipAfterSeconds : null,
    };
  }

  /** Active ads of one kind inside their schedule window, best first. */
  async active(kind: AdKind): Promise<PublicAd[]> {
    const cached = await this.redis.get(this.cacheKey(kind)).catch(() => null);
    if (cached) return JSON.parse(cached) as PublicAd[];
    const now = new Date();
    const rows = await this.ads
      .createQueryBuilder('ad')
      .where('ad.active = true')
      .andWhere('ad.kind = :kind', { kind })
      .andWhere('(ad."startsAt" IS NULL OR ad."startsAt" <= :now)', { now })
      .andWhere('(ad."endsAt" IS NULL OR ad."endsAt" >= :now)', { now })
      .orderBy('ad.priority', 'DESC')
      .addOrderBy('ad."createdAt"', 'DESC')
      .getMany();
    const out = rows
      .filter((r) => (kind === 'preroll' ? r.videoUrl : r.imageUrl))
      .map((r) => this.toPublic(r));
    await this.redis
      .set(this.cacheKey(kind), JSON.stringify(out), 'EX', CACHE_TTL)
      .catch(() => undefined);
    return out;
  }

  /** View / click counters. Unknown ids are ignored. */
  async record(id: string, type: AdEvent): Promise<void> {
    const col: Record<
      AdEvent,
      'impressions' | 'clicks' | 'skips' | 'completes'
    > = {
      impression: 'impressions',
      click: 'clicks',
      skip: 'skips',
      complete: 'completes',
    };
    await this.ads.increment({ id }, col[type], 1);
  }

  // ---- admin ----

  listAll(): Promise<Ad[]> {
    return this.ads.find({ order: { createdAt: 'DESC' } });
  }

  async create(dto: CreateAdDto): Promise<Ad> {
    this.validateKind(dto.kind, dto);
    const ad = this.ads.create({
      kind: dto.kind,
      title: dto.title.trim(),
      videoUrl: dto.videoUrl ?? null,
      imageUrl: dto.imageUrl ?? null,
      linkUrl: dto.linkUrl ?? null,
      placement:
        dto.kind === 'banner' ? (dto.placement ?? 'rectangle') : 'rectangle',
      skipAfterSeconds: dto.skipAfterSeconds ?? 10,
      priority: dto.priority ?? 0,
      active: dto.active ?? true,
      startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
      endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
    });
    const saved = await this.ads.save(ad);
    await this.invalidate();
    return saved;
  }

  async update(id: string, dto: UpdateAdDto): Promise<Ad> {
    const ad = await this.ads.findOne({ where: { id } });
    if (!ad) throw new NotFoundException('Ad not found');
    // only fields actually sent (class-transformer leaves the others undefined)
    const next = { ...ad };
    for (const [k, v] of Object.entries(dto)) {
      if (v !== undefined) (next as unknown as Record<string, unknown>)[k] = v;
    }
    if (dto.startsAt !== undefined)
      next.startsAt = dto.startsAt ? new Date(dto.startsAt) : null;
    if (dto.endsAt !== undefined)
      next.endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    this.validateKind(ad.kind, next);
    Object.assign(ad, next);
    const saved = await this.ads.save(ad);
    await this.invalidate();
    return saved;
  }

  async remove(id: string): Promise<void> {
    const r = await this.ads.delete({ id });
    if (!r.affected) throw new NotFoundException('Ad not found');
    await this.invalidate();
  }

  private validateKind(
    kind: AdKind,
    ad: { videoUrl?: string | null; imageUrl?: string | null },
  ) {
    if (kind === 'preroll' && !ad.videoUrl) {
      throw new BadRequestException('A preroll ad needs videoUrl');
    }
    if (kind === 'banner' && !ad.imageUrl) {
      throw new BadRequestException('A banner ad needs imageUrl');
    }
  }

  /** Development demo: one skippable pre-roll video and two banners. */
  async seedDemo(): Promise<void> {
    const count = await this.ads.count();
    if (count > 0) return;
    await this.ads.save([
      this.ads.create({
        kind: 'preroll',
        title: 'تبلیغ نمونه — تریلر Sintel',
        videoUrl: 'https://media.w3.org/2010/05/sintel/trailer.mp4',
        skipAfterSeconds: 10,
        priority: 10,
        active: true,
      }),
      this.ads.create({
        kind: 'banner',
        placement: 'square',
        title: 'آکو فیلم — فیلم‌های تازه هر هفته',
        imageUrl: 'https://picsum.photos/seed/akofilm/320/320',
        linkUrl: 'https://www.themoviedb.org/',
        priority: 5,
        active: true,
      }),
      this.ads.create({
        kind: 'banner',
        placement: 'rectangle',
        title: 'تبلیغ نمونه دوم — بنر مستطیلی',
        imageUrl:
          'https://placehold.co/960x200/1e3a8a/ffffff/png?text=Ako+Film',
        linkUrl: 'https://example.com/',
        priority: 1,
        active: true,
      }),
    ]);
    await this.invalidate();
    this.logger.log('Seeded 3 demo ads');
  }
}
