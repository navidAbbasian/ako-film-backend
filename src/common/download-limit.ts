import { HttpException, HttpStatus } from '@nestjs/common';
import type Redis from 'ioredis';
import type { Response } from 'express';

/**
 * Cap simultaneous file downloads per client (downloads are long and use
 * the most bandwidth). Counted in Redis so it holds across instances; the
 * slot is released when the response closes. Keys expire as a safety net.
 */
export async function holdDownloadSlot(
  redis: Redis,
  ip: string,
  limit: number,
  res: Response,
): Promise<void> {
  if (limit <= 0) return;
  const key = `dlc:${ip}`;
  const n = await redis
    .multi()
    .incr(key)
    .expire(key, 6 * 3600)
    .exec()
    .then((r) => Number(r?.[0]?.[1] ?? 0))
    .catch(() => 0);
  if (n > limit) {
    await redis.decr(key).catch(() => undefined);
    throw new HttpException(
      `Too many downloads at once (max ${limit}). Wait for one to finish.`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
  let released = false;
  res.on('close', () => {
    if (released) return;
    released = true;
    void redis.decr(key).catch(() => undefined);
  });
}
