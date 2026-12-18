import {
  Column,
  CreateDateColumn,
  Entity,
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
  skipAfterSeconds?: number | null;
}
