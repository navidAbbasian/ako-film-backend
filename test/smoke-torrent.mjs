// Torrent-engine smoke test against a RUNNING backend (pnpm start:prod).
//   node test/smoke-torrent.mjs [apiBase]
// Needs ffmpeg + ffprobe on PATH. Seeds a generated mp4+mkv from localhost (no
// internet/swarm needed), then checks resolve, byte-exact streaming, Range
// handling, MKV->MP4 remux and error paths.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebTorrent from 'webtorrent';

const API = process.argv[2] ?? 'http://localhost:4000/api';
const dir = mkdtempSync(join(tmpdir(), 'ako-smoke-'));
const mp4 = join(dir, 'media', 'sample.mp4');
const mkv = join(dir, 'media', 'sample2.mkv');
execFileSync('mkdir', ['-p', join(dir, 'media')]);
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=10:size=640x360:rate=25',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-c:v', 'libx264', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4]);
execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', mp4, '-c', 'copy', mkv]);
const original = readFileSync(mp4);

const seeder = new WebTorrent({ dht: false, lsd: false, tracker: false });
const torrent = await new Promise((r) => seeder.seed(join(dir, 'media'), { announce: [] }, r));
const magnet = `magnet:?xt=urn:btih:${torrent.infoHash}&dn=media&x.pe=127.0.0.1:${seeder.torrentPort}`;

const get = (path, headers = {}) => fetch(`${API}${path}`, { headers });
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
};

const resolve = await fetch(`${API}/play/resolve`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ magnet }),
}).then((r) => r.json());
const ih = torrent.infoHash;

await check('resolve picks the largest video, mode=direct', () => {
  assert.equal(resolve.fileName, 'sample.mp4');
  assert.equal(resolve.mode, 'direct');
});
await check('full GET is byte-identical', async () => {
  const buf = Buffer.from(await (await get(`/play/${ih}/0`)).arrayBuffer());
  assert.ok(buf.equals(original));
});
await check('Range bytes=1000-1999', async () => {
  const r = await get(`/play/${ih}/0`, { range: 'bytes=1000-1999' });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), `bytes 1000-1999/${original.length}`);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(original.subarray(1000, 2000)));
});
await check('suffix Range bytes=-500 returns the LAST 500 bytes', async () => {
  const r = await get(`/play/${ih}/0`, { range: 'bytes=-500' });
  assert.equal(r.status, 206);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(original.subarray(original.length - 500)));
});
await check('end past EOF is clamped; start past EOF is 416', async () => {
  assert.equal((await get(`/play/${ih}/0`, { range: `bytes=${original.length - 10}-99999999` })).status, 206);
  assert.equal((await get(`/play/${ih}/0`, { range: 'bytes=99999999-' })).status, 416);
});
await check('MKV is remuxed to a decodable MP4', async () => {
  const r = await get(`/play/${ih}/1`);
  assert.equal(r.headers.get('content-type'), 'video/mp4');
  const out = join(dir, 'remux.mp4');
  writeFileSync(out, Buffer.from(await r.arrayBuffer()));
  execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-f', 'null', '-']);
});
await check('status endpoint reports progress', async () => {
  const s = await (await get(`/play/${ih}/status`)).json();
  assert.ok(s.progress > 0);
});
await check('error paths: unknown torrent 404, bad index 404, junk magnet 400', async () => {
  assert.equal((await get(`/play/${'0'.repeat(40)}/0`)).status, 404);
  assert.equal((await get(`/play/${ih}/99`)).status, 404);
  const bad = await fetch(`${API}/play/resolve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"magnet":"hello"}' });
  assert.equal(bad.status, 400);
});

seeder.destroy();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
