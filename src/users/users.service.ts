import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from './user.entity';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
  ) {}

  findById(id: string): Promise<User | null> {
    return this.users.findOne({ where: { id } });
  }

  /** Includes passwordHash (normally not selected) — used by auth on login. */
  findByEmailWithHash(email: string): Promise<User | null> {
    return this.users
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.email = :email', { email })
      .getOne();
  }

  async update(
    id: string,
    data: Partial<Pick<User, 'displayName' | 'avatar' | 'passwordHash'>>,
  ): Promise<User | null> {
    await this.users.update({ id }, data);
    return this.findById(id);
  }

  /** Includes passwordHash — used to verify the current password. */
  findByIdWithHash(id: string): Promise<User | null> {
    return this.users
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.id = :id', { id })
      .getOne();
  }

  async create(data: {
    email: string;
    displayName: string;
    passwordHash: string;
  }): Promise<User> {
    const user = this.users.create(data);
    return this.users.save(user);
  }
}
