import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * An advertising campaign.
 * - preroll: a video shown before the main video starts (skippable after
 *   `skipAfterSeconds` seconds); needs `videoUrl`.
 * - banner: a small closable card (image + link); needs `imageUrl`.
 */
@Entity('ads')
export class Ad {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 10 })
  kind: 'preroll' | 'banner';

  /** Campaign / advertiser name (also shown on the banner). */
  @Column()
  title: string;

  @Column({ type: 'varchar', nullable: true })
  videoUrl: string | null;

  @Column({ type: 'varchar', nullable: true })
  imageUrl: string | null;

  /** Banner only: square → bottom-left corner, rectangle → wide bar at the bottom. */
  @Column({ type: 'varchar', length: 10, default: 'rectangle' })
  placement: 'square' | 'rectangle';

  @Column({ type: 'varchar', nullable: true })
  linkUrl: string | null;

  /** Seconds the viewer has to watch before the Skip button appears. */
  @Column({ type: 'int', default: 10 })
  skipAfterSeconds: number;

  /** Higher first. */
  @Column({ type: 'int', default: 0 })
  priority: number;

  @Column({ default: true })
  active: boolean;

  /** Optional schedule window (UTC). */
  @Column({ type: 'timestamptz', nullable: true })
  startsAt: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  @Column({ type: 'int', default: 0 })
  impressions: number;

  @Column({ type: 'int', default: 0 })
  clicks: number;

  /** Pre-roll ads: how often the viewer skipped / watched to the end. */
  @Column({ type: 'int', default: 0 })
  skips: number;

  @Column({ type: 'int', default: 0 })
  completes: number;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

/** What the site receives for an ad. */
export interface PublicAd {
  id: string;
  kind: 'preroll' | 'banner';
  title: string;
  videoUrl?: string | null;
  imageUrl?: string | null;
  linkUrl?: string | null;
  placement?: 'square' | 'rectangle' | null;
  skipAfterSeconds?: number | null;
}

/**
 * Global ad settings (one row, id = 1). Changed from the admin panel.
 */
@Entity('ad_settings')
export class AdSettings {
  @PrimaryColumn({ type: 'int' })
  id: number;

  @Column({ default: true })
  prerollEnabled: boolean;

  /** Master switch (true when either banner shape is on). */
  @Column({ default: true })
  bannersEnabled: boolean;

  @Column({ default: true })
  squareBannersEnabled: boolean;

  @Column({ default: true })
  rectangleBannersEnabled: boolean;

  /**
   * How often banners appear while watching (film minutes).
   * 0 = right at the start (used for testing); e.g. 20 = every 20 minutes.
   */
  @Column({ type: 'int', default: 0 })
  bannerIntervalMinutes: number;

  /** Auto-hide banners after this many seconds (0 = stay until closed). */
  @Column({ type: 'int', default: 0 })
  bannerDurationSeconds: number;

  @UpdateDateColumn()
  updatedAt: Date;
}

export interface PublicAdSettings {
  prerollEnabled: boolean;
  bannersEnabled: boolean;
  squareBannersEnabled: boolean;
  rectangleBannersEnabled: boolean;
  bannerIntervalMinutes: number;
  bannerDurationSeconds: number;
}
