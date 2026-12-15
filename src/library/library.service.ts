import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LikedItem, WatchProgress, WatchlistItem } from './library.entities';
import { ProgressDto, WatchlistDto } from './library.dto';

/** A title counts as finished past this fraction (credits). */
const FINISHED = 0.92;

@Injectable()
export class LibraryService {
  constructor(
    @InjectRepository(WatchProgress)
    private readonly progress: Repository<WatchProgress>,
    @InjectRepository(WatchlistItem)
    private readonly watchlist: Repository<WatchlistItem>,
    @InjectRepository(LikedItem)
    private readonly liked: Repository<LikedItem>,
  ) {}

  /** Everything the user watched, most recent first (finished included). */
  history(userId: string, limit = 100) {
    return this.progress.find({
      where: { userId },
      order: { updatedAt: 'DESC' },
      take: limit,
    });
  }

  listLikes(userId: string) {
    return this.liked.find({ where: { userId }, order: { createdAt: 'DESC' } });
  }

  async addLike(userId: string, dto: WatchlistDto) {
    await this.liked.upsert(
      {
        userId,
        mediaType: dto.mediaType,
        tmdbId: dto.tmdbId,
        title: dto.title,
        posterUrl: dto.posterUrl ?? null,
        releaseDate: dto.releaseDate ?? null,
        voteAverage: dto.voteAverage ?? 0,
      },
      ['userId', 'mediaType', 'tmdbId'],
    );
    return { ok: true };
  }

  async removeLike(userId: string, mediaType: 'movie' | 'tv', tmdbId: number) {
    await this.liked.delete({ userId, mediaType, tmdbId });
    return { ok: true };
  }

  async stats(userId: string) {
    const [watchlist, likes, watched] = await Promise.all([
      this.watchlist.count({ where: { userId } }),
      this.liked.count({ where: { userId } }),
      this.progress.count({ where: { userId } }),
    ]);
    return { watchlist, likes, watched };
  }

  /** Unfinished titles, most recent first. */
  async continueWatching(userId: string, limit = 20) {
    const rows = await this.progress.find({
      where: { userId },
      order: { updatedAt: 'DESC' },
      take: 60,
    });
    return rows
      .filter(
        (r) =>
          r.mediaType === 'tv' ||
          !r.duration ||
          r.position / r.duration < FINISHED,
      )
      .slice(0, limit);
  }

  getProgress(userId: string, mediaType: 'movie' | 'tv', tmdbId: number) {
    return this.progress.findOne({ where: { userId, mediaType, tmdbId } });
  }

  async saveProgress(userId: string, dto: ProgressDto) {
    await this.progress.upsert(
      {
        userId,
        mediaType: dto.mediaType,
        tmdbId: dto.tmdbId,
        imdbId: dto.imdbId ?? null,
        title: dto.title,
        posterUrl: dto.posterUrl ?? null,
        backdropUrl: dto.backdropUrl ?? null,
        season: dto.season ?? null,
        episode: dto.episode ?? null,
        position: dto.position,
        duration: dto.duration,
        infoHash: dto.infoHash ?? null,
        releaseName: dto.releaseName ?? null,
      },
      ['userId', 'mediaType', 'tmdbId'],
    );
    return { ok: true };
  }

  async removeProgress(
    userId: string,
    mediaType: 'movie' | 'tv',
    tmdbId: number,
  ) {
    await this.progress.delete({ userId, mediaType, tmdbId });
    return { ok: true };
  }

  listWatchlist(userId: string) {
    return this.watchlist.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
  }

  async addWatchlist(userId: string, dto: WatchlistDto) {
    await this.watchlist.upsert(
      {
        userId,
        mediaType: dto.mediaType,
        tmdbId: dto.tmdbId,
        title: dto.title,
        posterUrl: dto.posterUrl ?? null,
        releaseDate: dto.releaseDate ?? null,
        voteAverage: dto.voteAverage ?? 0,
      },
      ['userId', 'mediaType', 'tmdbId'],
    );
    return { ok: true };
  }

  async removeWatchlist(
    userId: string,
    mediaType: 'movie' | 'tv',
    tmdbId: number,
  ) {
    await this.watchlist.delete({ userId, mediaType, tmdbId });
    return { ok: true };
  }
}
