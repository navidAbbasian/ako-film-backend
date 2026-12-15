import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  email: string;

  @Column()
  displayName: string;

  /**
   * "preset:<n>" for a built-in avatar, or a small data:image/… URL the
   * browser resized before upload (≤ ~200 KB). Null = initials.
   */
  @Column({ type: 'text', nullable: true })
  avatar: string | null;

  // Never returned to clients — see toPublic()
  @Column({ select: false })
  passwordHash: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

export type PublicUser = Pick<
  User,
  'id' | 'email' | 'displayName' | 'avatar' | 'createdAt'
>;

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    avatar: user.avatar ?? null,
    createdAt: user.createdAt,
  };
}
