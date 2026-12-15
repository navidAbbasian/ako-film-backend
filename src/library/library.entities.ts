import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Where a user is in a title. One row per (user, title); for series it
 * tracks the latest episode watched, so "continue watching" shows one card.
 */
@Entity('watch_progress')
@Index(['userId', 'mediaType', 'tmdbId'], { unique: true })
export class WatchProgress {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column('uuid')
  userId: string;

  @Column({ type: 'varchar', length: 5 })
  mediaType: 'movie' | 'tv';

  @Column('int')
  tmdbId: number;

  @Column({ type: 'varchar', nullable: true })
  imdbId: string | null;

  @Column()
  title: string;

  @Column({ type: 'varchar', nullable: true })
  posterUrl: string | null;

  @Column({ type: 'varchar', nullable: true })
  backdropUrl: string | null;

  @Column({ type: 'int', nullable: true })
  season: number | null;

  @Column({ type: 'int', nullable: true })
  episode: number | null;

  /** Seconds. */
  @Column('float')
  position: number;

  @Column('float')
  duration: number;

  /** Last source used — to resume, and to keep the same release group. */
  @Column({ type: 'varchar', nullable: true })
  infoHash: string | null;

  @Column({ type: 'varchar', nullable: true })
  releaseName: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

@Entity('watchlist')
@Index(['userId', 'mediaType', 'tmdbId'], { unique: true })
export class WatchlistItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column('uuid')
  userId: string;

  @Column({ type: 'varchar', length: 5 })
  mediaType: 'movie' | 'tv';

  @Column('int')
  tmdbId: number;

  @Column()
  title: string;

  @Column({ type: 'varchar', nullable: true })
  posterUrl: string | null;

  @Column({ type: 'varchar', nullable: true })
  releaseDate: string | null;

  @Column({ type: 'float', default: 0 })
  voteAverage: number;

  @CreateDateColumn()
  createdAt: Date;
}

/** Titles the user liked (♥). Same shape as the watchlist. */
@Entity('liked')
@Index(['userId', 'mediaType', 'tmdbId'], { unique: true })
export class LikedItem {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column('uuid')
  userId: string;

  @Column({ type: 'varchar', length: 5 })
  mediaType: 'movie' | 'tv';

  @Column('int')
  tmdbId: number;

  @Column()
  title: string;

  @Column({ type: 'varchar', nullable: true })
  posterUrl: string | null;

  @Column({ type: 'varchar', nullable: true })
  releaseDate: string | null;

  @Column({ type: 'float', default: 0 })
  voteAverage: number;

  @CreateDateColumn()
  createdAt: Date;
}
