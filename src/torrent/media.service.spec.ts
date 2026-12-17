import { describe, it, expect } from 'vitest';
import { MediaService } from './media.service';
import { HlsService } from './hls.service';
import { PlayTokens } from './play-token';
import { TorrentService } from './torrent.service';
import { StreamsService } from '../streams/streams.service';

const a = (codec: string) => [
  { index: 0, codec, channels: 2, lang: '', title: '' },
];

describe('MediaService.decideMode', () => {
  const h264 = { codec: 'h264', width: 1920, height: 1080, tenBit: false };
  it('plays H.264/AAC MP4 directly', () => {
    expect(MediaService.decideMode('a.mp4', h264, a('aac'))).toBe('direct');
  });
  it('remuxes MKV or unsupported audio when video is fine', () => {
    expect(MediaService.decideMode('a.mkv', h264, a('aac'))).toBe('remux');
    expect(MediaService.decideMode('a.mp4', h264, a('ac3'))).toBe('remux');
  });
  it('transcodes HEVC and 10-bit H.264', () => {
    expect(
      MediaService.decideMode('a.mkv', { ...h264, codec: 'hevc' }, a('aac')),
    ).toBe('transcode');
    expect(
      MediaService.decideMode('a.mp4', { ...h264, tenBit: true }, a('aac')),
    ).toBe('transcode');
  });
});

describe('PlayTokens', () => {
  const t = new PlayTokens('secret', 60);
  const hash = 'dd8255ecdc7ca55fb0bbf81323d87062db2f4aec';
  it('verifies its own token for the same hash only', () => {
    const tok = t.sign(hash);
    expect(t.verify(hash, tok)).toBe(true);
    expect(t.verify(hash.replace('d', 'e'), tok)).toBe(false);
    expect(t.verify(hash, undefined)).toBe(false);
    expect(t.verify(hash, tok + 'x')).toBe(false);
  });
  it('rejects expired tokens', () => {
    const tok = t.sign(hash, Date.now() - 120_000);
    expect(t.verify(hash, tok)).toBe(false);
  });
});

describe('TorrentService.pickByName', () => {
  const files = [
    { name: 'Show.S01E01.1080p.mkv', length: 900 },
    { name: 'Show.S01E02.1080p.mkv', length: 800 },
    { name: 'Show.S01E10.1080p.mkv', length: 700 },
    { name: 'sample.mkv', length: 5000 },
  ];
  it('finds the episode in a season pack', () => {
    expect(TorrentService.pickByName(files, 1, 2)?.name).toBe(
      'Show.S01E02.1080p.mkv',
    );
    expect(TorrentService.pickByName(files, 1, 1)?.name).toBe(
      'Show.S01E01.1080p.mkv',
    );
  });
  it('falls back to the largest non-sample video', () => {
    expect(TorrentService.pickByName(files)?.name).toBe(
      'Show.S01E01.1080p.mkv',
    );
  });
});

describe('StreamsService name hints', () => {
  it('flags HEVC / DTS as not browser friendly', () => {
    expect(
      StreamsService.codecInfo('Movie 1080p x265 10bit').browserFriendly,
    ).toBe(false);
    expect(
      StreamsService.codecInfo('Movie 1080p BluRay DTS x264').browserFriendly,
    ).toBe(false);
    expect(StreamsService.codecInfo('Movie 1080p WEB x264 AAC')).toEqual({
      videoCodec: 'h264',
      browserFriendly: true,
    });
  });
  it('extracts the release group', () => {
    expect(
      StreamsService.releaseGroup('Show.S01E02.1080p.WEB.h264-NTb.mkv'),
    ).toBe('ntb');
    expect(StreamsService.releaseGroup('Movie (2010) [1080p] [YTS.MX]')).toBe(
      'yts.mx',
    );
  });
});

describe('MediaService.parseFirstPts', () => {
  it('reads the first video packet time from framecrc', () => {
    const out =
      '#tb 0: 1/1000\n#media_type 0: video\n0,      20000,      20000,       41,    12345, 0x1\n';
    expect(MediaService.parseFirstPts(out)).toBe(20);
  });
  it('returns null on garbage', () => {
    expect(MediaService.parseFirstPts('nothing')).toBeNull();
  });
});

describe('HlsService.efficient', () => {
  const v = { codec: 'h264', width: 1920, height: 1080, tenBit: false };
  const base = { duration: 100, video: v, audio: [] };
  it('uses HLS when both would re-encode, or when HLS can copy (H.264 MKV)', () => {
    expect(HlsService.efficient({ ...base, mode: 'transcode' }, 'a.mkv')).toBe(
      true,
    );
    expect(HlsService.efficient({ ...base, mode: 'remux' }, 'a.mkv')).toBe(
      true,
    );
  });
  it('keeps progressive for an MP4 that only needs its audio converted', () => {
    expect(HlsService.efficient({ ...base, mode: 'remux' }, 'a.mp4')).toBe(
      false,
    );
    expect(HlsService.efficient({ ...base, mode: 'direct' }, 'a.mp4')).toBe(
      false,
    );
  });
});
