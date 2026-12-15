import { describe, it, expect } from 'vitest';
import { parseRange } from './play.controller';

describe('parseRange', () => {
  const size = 1000;

  it('parses an explicit range', () => {
    expect(parseRange('bytes=0-99', size)).toEqual({ start: 0, end: 99 });
  });

  it('parses an open-ended range', () => {
    expect(parseRange('bytes=900-', size)).toEqual({ start: 900, end: 999 });
  });

  it('parses a suffix range as the LAST n bytes', () => {
    expect(parseRange('bytes=-500', size)).toEqual({ start: 500, end: 999 });
  });

  it('clamps a suffix larger than the file', () => {
    expect(parseRange('bytes=-5000', size)).toEqual({ start: 0, end: 999 });
  });

  it('clamps an end past EOF instead of rejecting', () => {
    expect(parseRange('bytes=900-99999', size)).toEqual({
      start: 900,
      end: 999,
    });
  });

  it('flags ranges starting at/after EOF as unsatisfiable', () => {
    expect(parseRange('bytes=1000-', size)).toBe('unsatisfiable');
    expect(parseRange('bytes=5000-6000', size)).toBe('unsatisfiable');
    expect(parseRange('bytes=-0', size)).toBe('unsatisfiable');
  });

  it('flags inverted ranges as unsatisfiable', () => {
    expect(parseRange('bytes=500-100', size)).toBe('unsatisfiable');
  });

  it('ignores malformed headers (serve whole file)', () => {
    expect(parseRange('bytes=abc', size)).toBeNull();
    expect(parseRange('bytes=-', size)).toBeNull();
    expect(parseRange('items=0-1', size)).toBeNull();
  });
});
