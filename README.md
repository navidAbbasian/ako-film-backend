# Ako Film — Backend 🎬

NestJS API for **Ako Film**, a movie & series streaming site that works **without a
media archive**: metadata is fetched live from TMDB and (from Phase 3) playback is
served on-demand from torrents via a self-hosted torrent engine.

> Frontend lives in a separate repo: **ako-film-frontend**.
>
> Remaining work, server sizing and decisions: **[ROADMAP.md](ROADMAP.md)**.

## Stack

- **NestJS 11** + TypeScript
- **PostgreSQL** (TypeORM) — users & accounts
- **Redis** (ioredis) — metadata cache
- **JWT** auth (passport-jwt, bcrypt)
- **TMDB** as the live metadata source

## API (Phase 1)

| Method | Route                         | Description                         |
|--------|-------------------------------|-------------------------------------|
| GET    | `/api/health`                 | Health check                        |
| POST   | `/api/auth/register`          | Create account → `{ user, accessToken }` |
| POST   | `/api/auth/login`             | Log in → `{ user, accessToken }`    |
| GET    | `/api/auth/me`                | Current user (Bearer token)         |
| GET    | `/api/media/trending`         | Trending movies & series            |
| GET    | `/api/media/search?q=`        | Multi search                        |
| GET    | `/api/media/:type/:id`        | `movie`/`tv` detail (+cast, trailer, imdbId) |

All media routes accept `?lang=en|fa`.

## API (Phase 2–5)

| Method | Route | Description |
|---|---|---|
| GET | `/api/media/...` | trending (`window=day\|week`), popular, top-rated, now-playing, upcoming, on-the-air, discover, genres, recommendations, `tv/:id/season/:n` |
| GET | `/api/streams/movie/:imdbId`, `/api/streams/series/:imdbId/:s/:e` | Torrentio sources + `browserFriendly`, `videoCodec`, `releaseGroup` |
| POST | `/api/play/resolve` | `{magnet, fileIdx?, season?, episode?}` → file + signed `token` (rate-limited; `PLAY_REQUIRES_LOGIN`) |
| GET | `/api/play/:hash/:idx/probe?t=` | ffprobe → `mode: direct\|remux\|transcode`, duration, audio tracks |
| GET | `/api/play/:hash/:idx/raw?t=` | file bytes with Range (direct mode) |
| GET | `/api/play/:hash/:idx/live?t=&start=&audio=` | ffmpeg fragmented MP4 from `start` s (remux, or H.264 re-encode for HEVC/10-bit) |
| GET | `/api/play/:hash/:idx/hls/index.m3u8?t=&audio=` | HLS (VOD) playlist; segments `hls/:audio/:n.ts` made on demand (copy at MKV keyframes, or re-encode on a 2/2/4 s grid). Used for iPhone/Safari (`HLS_MODE`) |
| GET | `/api/play/:hash/status?t=` | peers / speed / progress |
| GET | `/api/play/stats?key=` | engine + ffmpeg load (`STATS_TOKEN`, or localhost) |
| GET | `/api/subtitles?type=&imdbId=&season=&episode=&langs=fa,en&release=` | OpenSubtitles + SubDL, ranked by release match |
| GET | `/api/subtitles/:id/cues`, `/api/subtitles/:id/vtt?offset=` | decoded (Windows-1256 → UTF-8, ي/ك → ی/ک) |
| POST | `/api/subtitles/parse` | `{data: base64}` — user-uploaded .srt/.ass/.vtt/.zip |
| GET/PUT/DELETE | `/api/me/progress[/:type/:id]` | continue watching (JWT) |
| GET/PUT/DELETE | `/api/me/watchlist[/:type/:id]` | watchlist (JWT) |
| GET | `/api/direct?type=&title=&year=&season=&episode=` | CCloud dubbed/subbed files (`CCLOUD_ENABLED`) |

### How playback works (browser only, nothing to install)

1. `resolve` adds the torrent on **our** server (nothing is downloaded until read).
2. `probe` runs ffprobe over our own loopback `raw` URL and picks a mode:
   - **direct** — H.264/VP9/AV1 + AAC/Opus in MP4/WebM: the browser reads `raw` and seeks natively.
   - **remux** — browser-safe video in MKV, or AC3/DTS audio: `live` copies video, converts audio (cheap).
   - **transcode** — HEVC/x265 or 10-bit: `live` re-encodes to H.264 (CPU heavy, capped by `FFMPEG_MAX_TRANSCODES`).
3. In remux/transcode mode the player seeks by requesting `live?start=<seconds>`; ffmpeg seeks with Range requests, so only the needed pieces download.
4. Pieces ahead of the reader are marked critical (read-ahead scales with speed). Below `TORRENT_MIN_FREE_GB` only a sliding window is kept.

### Running it for many users

- CPU: one 1080p re-encode ≈ 2–4 cores. The UI recommends sources that don't need conversion (`browserFriendly`).
- Bandwidth: every viewer's video goes through this server. For users in Iran, put a cache/relay (e.g. nginx `proxy_cache` on `/api/play/*/raw`, or a CDN) close to them.
- Open `TORRENT_PORT` (TCP+UDP) in the firewall for more peers.
- Media URLs are signed (`?t=`, 12 h) so the engine can't be used as an open proxy; `resolve` is rate-limited per user/IP.

## Production

See [deploy/README.md](deploy/README.md) — one command with Docker Compose (HTTPS, migrations, daily DB backups).

## Dev quick start

```bash
# 1. infra (Postgres + Redis)
docker compose up -d

# 2. config — add your free TMDB key
cp .env.example .env        # then set TMDB_API_KEY

# 3. run
pnpm install
pnpm start:dev              # http://localhost:4000/api
```

> Postgres is published on host port **5433** (to avoid clashing with a native
> Postgres on 5432). See `docker-compose.yml`.

## Roadmap

- **Phase 1** — metadata (TMDB) + user accounts ✅
- **Phase 2** — stream discovery via Torrentio API ✅
- **Phase 3** — self-hosted torrent engine (HTTP range streaming + ffmpeg conversion) ✅
- **HLS** — on-demand HLS for iPhone/Safari (`HLS_MODE`), MKV keyframe index, segment cache ✅
- **Phase 4** — Persian subtitles ✅
- **Phase 5** — own scraper + Persian / dubbed content
