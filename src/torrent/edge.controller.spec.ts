import { describe, it, expect } from 'vitest';
import { EdgeController } from './edge.controller';
import { PlayTokens } from './play-token';

describe('EdgeController.allowed', () => {
  const tokens = new PlayTokens('s'.repeat(40));
  const h = 'dd8255ecdc7ca55fb0bbf81323d87062db2f4aec';
  const t = tokens.sign(h);
  it('accepts a token signed for the file in the path', () => {
    expect(
      EdgeController.allowed(tokens, `/api/play/${h}/3/hls/0/12.ts?t=${t}`),
    ).toBe(true);
    expect(
      EdgeController.allowed(tokens, `/api/play/${h}/3/raw?t=${t}&dl=1`),
    ).toBe(true);
  });
  it('rejects other files, missing tokens and other paths', () => {
    const other = 'a'.repeat(40);
    expect(
      EdgeController.allowed(tokens, `/api/play/${other}/3/hls/0/12.ts?t=${t}`),
    ).toBe(false);
    expect(EdgeController.allowed(tokens, `/api/play/${h}/3/hls/0/12.ts`)).toBe(
      false,
    );
    expect(EdgeController.allowed(tokens, `/api/me/progress?t=${t}`)).toBe(
      false,
    );
  });
  it('handles direct (CCloud) sources', () => {
    const id = '0123456789abcdef';
    expect(
      EdgeController.allowed(
        tokens,
        `/api/direct/${id}/hls/0/1.ts?t=${tokens.sign(`direct-${id}`)}`,
      ),
    ).toBe(true);
  });
});
