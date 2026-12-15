import { describe, it, expect } from 'vitest';
import * as iconv from 'iconv-lite';
import {
  decode,
  matchScore,
  parse,
  parseBuffer,
  toVtt,
} from './subtitle-parse';

const SRT = `1
00:00:01,000 --> 00:00:02,500
<font color="red">سلام</font>

2
00:01:03,20 --> 00:01:05,000
<i>دنیا</i>
`;

describe('subtitle parsing', () => {
  it('parses SRT and strips tags except i/b/u', () => {
    const cues = parse(SRT);
    expect(cues).toEqual([
      { s: 1, e: 2.5, t: 'سلام' },
      { s: 63.2, e: 65, t: '<i>دنیا</i>' },
    ]);
  });

  it('decodes Windows-1256 Persian and fixes Arabic ي/ك', () => {
    const buf = iconv.encode(SRT.replace('سلام', 'كيف'), 'windows-1256');
    const cues = parseBuffer(buf, 'fa');
    expect(cues[0].t).toBe('کیف');
  });

  it('keeps UTF-8 as-is', () => {
    expect(decode(Buffer.from('﻿سلام'), undefined, 'fa')).toBe('سلام');
  });

  it('parses ASS dialogue lines', () => {
    const ass = `[Script Info]\nDialogue: 0,0:00:01.50,0:00:03.00,Default,,0,0,0,,{\\an8}Hi\\Nthere`;
    expect(parse(ass)).toEqual([{ s: 1.5, e: 3, t: 'Hi\nthere' }]);
  });

  it('writes shifted WebVTT', () => {
    expect(toVtt([{ s: 1, e: 2, t: 'x' }], 0.5)).toContain(
      '00:00:01.500 --> 00:00:02.500',
    );
  });

  it('scores the same release group highest', () => {
    const rel = 'Movie.2010.1080p.BluRay.x264-SPARKS.mkv';
    expect(
      matchScore('Movie.2010.1080p.BluRay.x264-SPARKS', rel),
    ).toBeGreaterThan(matchScore('Movie.2010.720p.WEB-DL-OTHER', rel));
  });
});
