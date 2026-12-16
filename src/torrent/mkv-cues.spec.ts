import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { existsSync, readFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  keyframeSegments,
  readMkvKeyframes,
  uniformSegments,
} from './mkv-cues';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('readMkvKeyframes', () => {
  it.skipIf(!hasFfmpeg)(
    'reads keyframe times from the Cues index',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'cues-'));
      const file = join(dir, 'k.mkv');
      // keyframe every 2.5 s (gop 60 @ 24 fps), 20 s long, with audio
      execFileSync('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=160x90:rate=24',
        '-f',
        'lavfi',
        '-i',
        'sine',
        '-t',
        '20',
        '-c:v',
        'libx264',
        '-g',
        '60',
        '-keyint_min',
        '60',
        '-sc_threshold',
        '0',
        '-c:a',
        'aac',
        file,
      ]);
      expect(existsSync(file)).toBe(true);
      const buf = readFileSync(file);
      let reads = 0;
      const kf = await readMkvKeyframes((s, e) => {
        reads++;
        return Promise.resolve(buf.subarray(s, e + 1));
      }, buf.length);
      expect(kf).not.toBeNull();
      expect(kf!.slice(0, 4)).toEqual([0, 2.5, 5, 7.5]);
      expect(reads).toBeLessThan(10);
    },
  );

  it('returns null for non-Matroska data', async () => {
    const junk = Buffer.from('not a video file at all');
    expect(
      await readMkvKeyframes(
        (s, e) => Promise.resolve(junk.subarray(s, e + 1)),
        junk.length,
      ),
    ).toBeNull();
  });
});

describe('segments', () => {
  it('groups keyframes into ≥ target segments', () => {
    expect(
      keyframeSegments([0, 2.5, 5, 7.5, 10, 12.5, 15, 17.5], 20, 6),
    ).toEqual([0, 7.5, 15]);
  });
  it('makes a grid with short warm-up segments', () => {
    expect(uniformSegments(20)).toEqual([0, 2, 4, 8, 12, 16]);
    expect(uniformSegments(3)).toEqual([0, 2]);
  });
});
