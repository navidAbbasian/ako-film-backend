/**
 * Read video keyframe times from a Matroska file's index (Cues) with a few
 * small byte-range reads — no need to download the whole file. Used to cut
 * HLS segments exactly at keyframes when the video is copied (not
 * re-encoded).
 *
 * Layout: EBML header, then Segment { SeekHead, Info, Tracks, …Clusters…,
 * Cues }. SeekHead tells where Info/Tracks/Cues are (offsets relative to
 * the Segment's data start).
 */

export type RangeReader = (start: number, end: number) => Promise<Buffer>;

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  Cluster: 0x1f43b675,
} as const;

const HEAD_BYTES = 512 * 1024;
const MAX_ELEMENT = 16 * 1024 * 1024;

interface El {
  start: number; // absolute offset of the element header
  id: number;
  size: number; // -1 = unknown
  dataStart: number; // absolute offset of the payload
}

/** Read an EBML variable-length integer at `pos`. */
function vint(
  buf: Buffer,
  pos: number,
  keepMarker: boolean,
): { value: number; len: number } | null {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && !(first & mask)) {
    len++;
    mask >>= 1;
  }
  if (len > 8 || pos + len > buf.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  let allOnes = (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < len; i++) {
    value = value * 256 + buf[pos + i];
    if (buf[pos + i] !== 0xff) allOnes = false;
  }
  if (!keepMarker && allOnes) value = -1; // "unknown size"
  return { value, len };
}

/** Parse the element header at `pos` (relative to buf), base = absolute offset of buf[0]. */
function header(buf: Buffer, pos: number, base: number): El | null {
  const id = vint(buf, pos, true);
  if (!id) return null;
  const size = vint(buf, pos + id.len, false);
  if (!size) return null;
  return {
    start: base + pos,
    id: id.value,
    size: size.value,
    dataStart: base + pos + id.len + size.len,
  };
}

/** Iterate direct children inside buf[from, to). */
function* children(
  buf: Buffer,
  from: number,
  to: number,
  base: number,
): Generator<El> {
  let pos = from;
  while (pos < to) {
    const el = header(buf, pos, base);
    if (!el || el.size < 0) return;
    yield el;
    pos = el.dataStart - base + el.size;
  }
}

function uint(buf: Buffer, start: number, size: number): number {
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + buf[start + i];
  return v;
}

export async function readMkvKeyframes(
  read: RangeReader,
  fileSize: number,
): Promise<number[] | null> {
  const head = await read(0, Math.min(fileSize, HEAD_BYTES) - 1);
  // EBML header
  const ebml = header(head, 0, 0);
  if (!ebml || ebml.id !== ID.EBML) return null;
  const seg = header(head, ebml.dataStart + ebml.size, 0);
  if (!seg || seg.id !== ID.Segment) return null;
  const segData = seg.dataStart;

  // Where are Info / Tracks / Cues? (SeekHead, plus whatever is in the head.)
  const pos: Partial<Record<number, number>> = {};
  for (const el of children(head, segData, head.length, 0)) {
    if (el.id === ID.Cluster) break;
    if (el.id === ID.SeekHead && el.dataStart + el.size <= head.length) {
      for (const seek of children(
        head,
        el.dataStart,
        el.dataStart + el.size,
        0,
      )) {
        if (seek.id !== ID.Seek) continue;
        let target = 0;
        let at = -1;
        for (const f of children(
          head,
          seek.dataStart,
          seek.dataStart + seek.size,
          0,
        )) {
          if (f.id === ID.SeekID) target = uint(head, f.dataStart, f.size);
          if (f.id === ID.SeekPosition) at = uint(head, f.dataStart, f.size);
        }
        if (target && at >= 0) pos[target] ??= segData + at;
      }
    } else {
      pos[el.id] ??= el.start;
    }
  }
  if (pos[ID.Cues] == null) return null;

  const timecodeScale = await readScalar(
    read,
    head,
    pos[ID.Info],
    ID.TimecodeScale,
    1_000_000,
  );
  const videoTrack = await readVideoTrack(read, head, pos[ID.Tracks]);

  // Cues element
  const cuesHead = await read(
    pos[ID.Cues]!,
    Math.min(fileSize - 1, pos[ID.Cues]! + 15),
  );
  const cues = header(cuesHead, 0, pos[ID.Cues]!);
  if (!cues || cues.id !== ID.Cues || cues.size <= 0 || cues.size > MAX_ELEMENT)
    return null;
  const body = await read(cues.dataStart, cues.dataStart + cues.size - 1);

  const times: number[] = [];
  for (const cp of children(body, 0, body.length, 0)) {
    if (cp.id !== ID.CuePoint) continue;
    let t = -1;
    let forVideo = videoTrack == null;
    for (const f of children(body, cp.dataStart, cp.dataStart + cp.size, 0)) {
      if (f.id === ID.CueTime) t = uint(body, f.dataStart, f.size);
      if (f.id === ID.CueTrackPositions && videoTrack != null) {
        for (const g of children(body, f.dataStart, f.dataStart + f.size, 0)) {
          if (
            g.id === ID.CueTrack &&
            uint(body, g.dataStart, g.size) === videoTrack
          )
            forVideo = true;
        }
      }
    }
    if (t >= 0 && forVideo) times.push((t * timecodeScale) / 1e9);
  }
  const sorted = [...new Set(times)].sort((a, b) => a - b);
  return sorted.length >= 2 ? sorted : null;
}

/** Load an element at absolute `at` (from the head buffer if inside it). */
async function loadElement(
  read: RangeReader,
  head: Buffer,
  at: number | undefined,
): Promise<{ buf: Buffer; el: El } | null> {
  if (at == null) return null;
  // Header might be anywhere; read a small window and re-parse.
  const win =
    at + 16 <= head.length
      ? head.subarray(at, at + 16)
      : await read(at, at + 15);
  const el = header(win, 0, at);
  if (!el || el.size < 0 || el.size > MAX_ELEMENT) return null;
  const buf =
    el.dataStart + el.size <= head.length
      ? head.subarray(el.dataStart, el.dataStart + el.size)
      : await read(el.dataStart, el.dataStart + el.size - 1);
  return { buf, el };
}

async function readScalar(
  read: RangeReader,
  head: Buffer,
  at: number | undefined,
  id: number,
  fallback: number,
): Promise<number> {
  const got = await loadElement(read, head, at).catch(() => null);
  if (!got) return fallback;
  for (const f of children(got.buf, 0, got.buf.length, 0)) {
    if (f.id === id) return uint(got.buf, f.dataStart, f.size) || fallback;
  }
  return fallback;
}

async function readVideoTrack(
  read: RangeReader,
  head: Buffer,
  at: number | undefined,
): Promise<number | null> {
  const got = await loadElement(read, head, at).catch(() => null);
  if (!got) return null;
  for (const te of children(got.buf, 0, got.buf.length, 0)) {
    if (te.id !== ID.TrackEntry) continue;
    let num = -1;
    let type = -1;
    for (const f of children(
      got.buf,
      te.dataStart,
      te.dataStart + te.size,
      0,
    )) {
      if (f.id === ID.TrackNumber) num = uint(got.buf, f.dataStart, f.size);
      if (f.id === ID.TrackType) type = uint(got.buf, f.dataStart, f.size);
    }
    if (type === 1 && num > 0) return num;
  }
  return null;
}

/**
 * Group keyframes into segments of at least `target` seconds.
 * Returns segment start times; the last segment ends at `duration`.
 */
export function keyframeSegments(
  keyframes: number[],
  duration: number,
  target = 6,
): number[] {
  const starts = [0];
  for (const k of keyframes) {
    if (k <= 0 || k >= duration - 1) continue;
    if (k - starts[starts.length - 1] >= target) starts.push(k);
  }
  return starts;
}

/**
 * Segment grid for re-encoded video (we force keyframes on it). The first
 * segments are short so playback starts sooner; seeks land on `target`
 * boundaries, so a smaller target means a shorter wait after a seek.
 */
export function uniformSegments(
  duration: number,
  target = 4,
  warmup = [2, 2],
): number[] {
  const starts = [0];
  let t = 0;
  for (const w of warmup) {
    if (t + w >= duration) return starts;
    t += w;
    starts.push(t);
  }
  while (t + target < duration) {
    t += target;
    starts.push(t);
  }
  return starts;
}
