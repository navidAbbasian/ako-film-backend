import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Short-lived signed tokens for media URLs. A <video> element can't send an
 * Authorization header, so the stream URLs carry ?t=<token> instead. This
 * keeps our torrent engine from being used as an open streaming proxy.
 */
export class PlayTokens {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds = 12 * 3600,
  ) {}

  sign(infoHash: string, now = Date.now()): string {
    const exp = Math.floor(now / 1000) + this.ttlSeconds;
    return `${exp}.${this.mac(infoHash.toLowerCase(), exp)}`;
  }

  verify(
    infoHash: string,
    token: string | undefined,
    now = Date.now(),
  ): boolean {
    if (!token) return false;
    const [expStr, sig] = token.split('.');
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || !sig || exp * 1000 < now) return false;
    const expected = Buffer.from(this.mac(infoHash.toLowerCase(), exp));
    const got = Buffer.from(sig);
    return got.length === expected.length && timingSafeEqual(got, expected);
  }

  private mac(infoHash: string, exp: number): string {
    return createHmac('sha256', this.secret)
      .update(`${infoHash}.${exp}`)
      .digest('base64url');
  }
}
