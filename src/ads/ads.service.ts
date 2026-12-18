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
import { Ad, type PublicAd } from './ad.entity';
import { CreateAdDto, UpdateAdDto } from './ads.dto';
import { REDIS_CLIENT } from '../redis/redis.module';

export type AdKind = 'preroll' | 'banner';
export type AdEvent = 'impression' | 'click' | 'skip' | 'complete';
const CACHE_TTL = 60;

@Injectable()
export class AdsService implements OnModuleInit {
  private readonly logger = new Logger(AdsService.name);

  constructor(
    @InjectRepository(Ad) private readonly ads: Repository<Ad>,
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

  private async invalidate() {
    await this.redis
      .del(this.cacheKey('preroll'), this.cacheKey('banner'))
      .catch(() => undefined);
  }

  private toPublic(ad: Ad): PublicAd {
    return {
      id: ad.id,
      kind: ad.kind,
      title: ad.title,
      videoUrl: ad.kind === 'preroll' ? ad.videoUrl : null,
      imageUrl: ad.kind === 'banner' ? ad.imageUrl : null,
      linkUrl: ad.linkUrl,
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
    if (type === 'impression')
      await this.ads.increment({ id }, 'impressions', 1);
    else if (type === 'click') await this.ads.increment({ id }, 'clicks', 1);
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
        title: 'آکو فیلم — فیلم‌های تازه هر هفته',
        imageUrl: 'https://picsum.photos/seed/akofilm/560/320',
        linkUrl: 'https://www.themoviedb.org/',
        priority: 5,
        active: true,
      }),
      this.ads.create({
        kind: 'banner',
        title: 'تبلیغ نمونه دوم',
        imageUrl:
          'https://placehold.co/560x320/1e3a8a/ffffff/png?text=Ako+Film',
        linkUrl: 'https://example.com/',
        priority: 1,
        active: true,
      }),
    ]);
    await this.invalidate();
    this.logger.log('Seeded 3 demo ads');
  }
}
