# Ako Film — Backend 🎬

NestJS API for **Ako Film**, a movie & series streaming site that works **without a
media archive**: metadata is fetched live from TMDB and (from Phase 3) playback is
served on-demand from torrents via a self-hosted torrent engine.

> Frontend lives in a separate repo: **ako-film-frontend**.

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
- **Phase 2** — stream discovery via Torrentio API
- **Phase 3** — self-hosted torrent engine (HTTP range streaming)
- **Phase 4** — Persian subtitles
- **Phase 5** — own scraper + Persian / dubbed content
