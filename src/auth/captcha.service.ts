import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import type Redis from 'ioredis';
import svgCaptcha from 'svg-captcha';
import { REDIS_CLIENT } from '../redis/redis.module';

const TTL_SECONDS = 5 * 60;

/**
 * Self-hosted image captcha (no Google/Cloudflare — those are unreliable
 * for users in Iran). The answer lives in Redis for 5 minutes and can be
 * used exactly once.
 */
@Injectable()
export class CaptchaService {
  readonly enabled: boolean;

  constructor(
    config: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {
    this.enabled = config.get<string>('CAPTCHA_ENABLED', 'true') !== 'false';
  }

  async create(): Promise<{ id: string; svg: string }> {
    const c = svgCaptcha.create({
      size: 5,
      // No look-alike characters (0/O, 1/l/I…)
      charPreset: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
      noise: 3,
      color: true,
      background: '#1b1b24',
      width: 160,
      height: 56,
      fontSize: 52,
    });
    const id = randomUUID();
    await this.redis.set(
      `captcha:${id}`,
      c.text.toUpperCase(),
      'EX',
      TTL_SECONDS,
    );
    return { id, svg: c.data };
  }

  /** Throws 400 unless the answer matches; the captcha is consumed either way. */
  async verify(
    id: string | undefined,
    answer: string | undefined,
  ): Promise<void> {
    if (!this.enabled) return;
    if (!id || !answer) throw new BadRequestException('CAPTCHA_REQUIRED');
    const key = `captcha:${id}`;
    const expected = await this.redis
      .multi()
      .get(key)
      .del(key)
      .exec()
      .then((r) => (r?.[0]?.[1] as string | null) ?? null)
      .catch(() => null);
    if (!expected || expected !== answer.trim().toUpperCase()) {
      throw new BadRequestException('CAPTCHA_INVALID');
    }
  }
}
