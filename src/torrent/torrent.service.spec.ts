import { describe, it, expect } from 'vitest';
import { TorrentService } from './torrent.service';

describe('TorrentService.infoHashFromMagnet', () => {
  const hex = 'dd8255ecdc7ca55fb0bbf81323d87062db2f4aec';

  it('extracts and lower-cases a 40-char hex hash', () => {
    expect(
      TorrentService.infoHashFromMagnet(
        `magnet:?xt=urn:btih:${hex.toUpperCase()}&dn=x`,
      ),
    ).toBe(hex);
  });

  it('accepts a 32-char base32 hash', () => {
    const b32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    expect(
      TorrentService.infoHashFromMagnet(`magnet:?xt=urn:btih:${b32}`),
    ).toBe(b32.toLowerCase());
  });

  it('returns null for junk', () => {
    expect(TorrentService.infoHashFromMagnet('hello')).toBeNull();
    expect(
      TorrentService.infoHashFromMagnet('magnet:?xt=urn:btih:abc'),
    ).toBeNull();
  });
});
