import { isUtf8 } from 'buffer';
import AdmZip from 'adm-zip';
import * as iconv from 'iconv-lite';

/** One subtitle line: start/end in seconds, text (may contain <i>/<b>/<u>). */
export interface Cue {
  s: number;
  e: number;
  t: string;
}

const BOM = new RegExp('^\\uFEFF');
const SUB_EXT = /\.(srt|vtt|ass|ssa|sub)$/i;

/** From a zip archive pick the subtitle for SxxEyy, else the first .srt. */
export function pickFromZip(
  buf: Buffer,
  season?: number,
  episode?: number,
): Buffer {
  const entries = new AdmZip(buf)
    .getEntries()
    .filter((e) => !e.isDirectory && SUB_EXT.test(e.entryName));
  if (!entries.length) throw new Error('No subtitle file inside archive');
  if (season && episode) {
    const patterns = [
      new RegExp(`s0*${season}[ ._-]*e0*${episode}(?!\\d)`, 'i'),
      new RegExp(`(?<!\\d)0*${season}x0*${episode}(?!\\d)`, 'i'),
      new RegExp(`(?:e|ep|episode)[ ._-]*0*${episode}(?!\\d)`, 'i'),
    ];
    for (const re of patterns) {
      const m = entries.find((e) => re.test(e.entryName));
      if (m) return m.getData();
    }
  }
  const srt = entries.filter((e) => /\.srt$/i.test(e.entryName));
  return (srt[0] ?? entries[0]).getData();
}

/**
 * Bytes → text. Persian subtitles are very often Windows-1256 rather than
 * UTF-8, which is why so many sites show gibberish (Ø¢Ù…Ø¯).
 */
export function decode(buf: Buffer, hint?: string, lang?: string): string {
  if (buf[0] === 0xff && buf[1] === 0xfe)
    return iconv.decode(buf.subarray(2), 'utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff)
    return iconv.decode(buf.subarray(2), 'utf16be');
  if (isUtf8(buf)) return buf.toString('utf8').replace(BOM, '');
  let enc = (hint ?? '').toLowerCase().replace(/^cp/, 'windows-');
  if (!enc || enc.includes('utf') || !iconv.encodingExists(enc)) {
    enc = lang === 'en' ? 'windows-1252' : 'windows-1256';
  }
  return iconv.decode(buf, enc);
}

const toSec = (h: string | number, m: string, s: string, ms: string) =>
  Number(h) * 3600 +
  Number(m) * 60 +
  Number(s) +
  Number(String(ms).padEnd(3, '0').slice(0, 3)) / 1000;

const clean = (t: string) =>
  t
    .replace(/\{\\[^}]*\}/g, '') // ASS override tags {\an8}
    .replace(/<(?!\/?(?:i|b|u)>)[^>]*>/g, '') // keep only <i>/<b>/<u>
    .replace(/\\N/gi, '\n')
    .trim();

/** Parse SRT / WebVTT / ASS / SSA text into sorted cues. */
export function parse(text: string): Cue[] {
  text = text.replace(/\r\n?/g, '\n');
  const cues: Cue[] = [];
  if (/^\s*\[Script Info\]/i.test(text) || /^Dialogue:/m.test(text)) {
    for (const line of text.split('\n')) {
      const m = line.match(
        /^Dialogue:\s*[^,]*,(\d+):(\d+):(\d+)[.:](\d+),(\d+):(\d+):(\d+)[.:](\d+),(?:[^,]*,){6}(.*)$/,
      );
      if (m) {
        const t = clean(m[9]);
        if (t)
          cues.push({
            s: toSec(m[1], m[2], m[3], m[4] + '0'),
            e: toSec(m[5], m[6], m[7], m[8] + '0'),
            t,
          });
      }
    }
  } else {
    const re =
      /(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})[^\n]*\n([\s\S]*?)(?=\n\s*\n|$)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const t = clean(m[9].replace(/\n\d+\s*$/, ''));
      if (t)
        cues.push({
          s: toSec(m[1] ?? 0, m[2], m[3], m[4]),
          e: toSec(m[5] ?? 0, m[6], m[7], m[8]),
          t,
        });
    }
  }
  return cues.sort((a, b) => a.s - b.s);
}

/** Arabic Yeh/Kaf → Persian forms (old Windows-1256 files use the Arabic ones). */
export const persianize = (t: string) =>
  t.replace(/ي/g, 'ی').replace(/ك/g, 'ک');

export function parseBuffer(
  buf: Buffer,
  lang: string,
  opts: { hint?: string; season?: number; episode?: number } = {},
): Cue[] {
  if (!buf?.length) throw new Error('Empty file');
  if (buf[0] === 0x50 && buf[1] === 0x4b)
    buf = pickFromZip(buf, opts.season, opts.episode);
  let text = decode(buf, opts.hint, lang);
  if (lang === 'fa') text = persianize(text);
  const cues = parse(text);
  if (!cues.length) throw new Error('Could not parse subtitle file');
  return cues;
}

const vttTime = (s: number) => {
  const ms = Math.round(Math.max(0, s) * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}.${p(ms % 1000, 3)}`;
};

/** SubRip (.srt) text — what VLC / MX Player expect. UTF-8 with BOM. */
export function toSrt(cues: Cue[], offset = 0): string {
  const t = (s: number) => vttTime(s).replace('.', ',');
  return (
    '\uFEFF' +
    cues
      .filter((c) => c.e + offset > 0)
      .map(
        (c, i) => `${i + 1}\n${t(c.s + offset)} --> ${t(c.e + offset)}\n${c.t}`,
      )
      .join('\n\n') +
    '\n'
  );
}

/** WebVTT text; `offset` (seconds) shifts every cue. */
export function toVtt(cues: Cue[], offset = 0): string {
  return (
    'WEBVTT\n\n' +
    cues
      .filter((c) => c.e + offset > 0)
      .map(
        (c) =>
          `${vttTime(c.s + offset)} --> ${vttTime(c.e + offset)}\n${c.t.replace(/-->/g, '→').replace(/\n\s*\n/g, '\n')}`,
      )
      .join('\n\n') +
    '\n'
  );
}

// ---- release matching: a sub made for the same release is almost always in sync ----

const SOURCES: [string, RegExp][] = [
  ['bluray', /\b(blu-?ray|bd-?rip|br-?rip|bdremux|bd25|bd50)\b/],
  ['web', /\b(web-?dl|web-?rip|web|amzn|nf|dsnp|hmax|atvp)\b/],
  ['hdtv', /\b(hdtv|pdtv)\b/],
  ['dvd', /\b(dvd-?rip|dvd)\b/],
];
const NOISE = new Set([
  'mkv',
  'mp4',
  'avi',
  'srt',
  'zip',
  'the',
  'and',
  'of',
  'x264',
  'x265',
  'h264',
  'h265',
  'hevc',
  'aac',
  'ddp5',
  'dd5',
  'ac3',
]);

function releaseInfo(name = '') {
  const s = name
    .toLowerCase()
    .replace(/\.(mkv|mp4|avi|srt|ass|ssa|vtt|zip)$/, '');
  return {
    group: /-([a-z0-9]+)(?:\[[^\]]*\])?$/.exec(s)?.[1] ?? '',
    source: SOURCES.find(([, re]) => re.test(s))?.[0] ?? '',
    res: /\b(2160p|1080p|720p|480p)\b/.exec(s)?.[1] ?? '',
    words: new Set(
      s.split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !NOISE.has(w)),
    ),
  };
}

/** 0 (unrelated) … ~10 (same release). */
export function matchScore(subName?: string, release?: string): number {
  if (!subName || !release) return 0;
  const a = releaseInfo(subName);
  const b = releaseInfo(release);
  let score = 0;
  if (a.group && a.group === b.group) score += 5;
  if (a.source && a.source === b.source) score += 2;
  if (a.res && a.res === b.res) score += 1;
  const shared = [...a.words].filter((w) => b.words.has(w)).length;
  score += (2 * shared) / Math.max(1, Math.min(a.words.size, b.words.size));
  return Math.round(score * 10) / 10;
}
