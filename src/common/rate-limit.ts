import { HttpException, HttpStatus } from '@nestjs/common';
import type Redis from 'ioredis';

/**
 * Fixed-window rate limit backed by Redis (shared across instances).
 * Throws 429 when `key` exceeded `limit` hits within `windowSeconds`.
 * If Redis is down we fail open — availability beats strictness here.
 */
export async function rateLimit(
  redis: Redis,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<void> {
  if (limit <= 0) return;
  const k = `rl:${key}:${Math.floor(Date.now() / 1000 / windowSeconds)}`;
  const n = await redis
    .multi()
    .incr(k)
    .expire(k, windowSeconds)
    .exec()
    .then((r) => Number(r?.[0]?.[1] ?? 0))
    .catch(() => 0);
  if (n > limit) {
    throw new HttpException(
      'Too many requests — please wait a minute and try again.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/**
 * Client IP. main.ts sets express 'trust proxy' to loopback, so req.ip is
 * the real client behind our own proxy but X-Forwarded-For can't be spoofed
 * by clients connecting directly.
 */
export function clientIp(req: { ip?: string }): string {
  return req.ip || 'unknown';
}
