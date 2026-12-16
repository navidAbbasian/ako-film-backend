# Deploying Ako Film (single server)

**Server:** Linux with Docker + Compose, ports 80/443 open, 6881 TCP+UDP open
(BitTorrent) and 6882 UDP (DHT), a domain whose DNS points at the server. Fast unmetered network
and NVMe disk matter most (see the backend README for sizing).

```bash
mkdir ~/ako && cd ~/ako
git clone https://github.com/navidAbbasian/ako-film-backend.git
git clone https://github.com/navidAbbasian/ako-film-frontend.git
cd ako-film-backend/deploy
cp .env.prod.example .env
nano .env                         # DOMAIN, DB_PASSWORD, secrets, TMDB key…
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml logs -f api   # watch first boot
```

On first boot the API applies database migrations automatically, Caddy fetches
the HTTPS certificate, and the site is live at `https://$DOMAIN`.

## Everyday operations

| Task | Command (in `deploy/`) |
|---|---|
| Update to latest code | `git -C .. pull && git -C ../../ako-film-frontend pull && docker compose -f docker-compose.prod.yml up -d --build` |
| Logs | `docker compose -f docker-compose.prod.yml logs -f --tail=200 api web caddy` |
| Server load (torrents, ffmpeg) | `curl -s "https://$DOMAIN/api/play/stats?key=$STATS_TOKEN"` |
| Uptime monitoring + alerts | `docker compose -f docker-compose.prod.yml --profile monitoring up -d`, then SSH tunnel to port 3001 |
| Database backups | `./backups/` (daily, kept 7 days / 4 weeks / 6 months) |
| Restore a backup | `gunzip -c backups/daily/<file>.sql.gz \| docker compose -f docker-compose.prod.yml exec -T postgres psql -U $DB_USER $DB_NAME` |
| Roll back to a release | `git -C .. checkout v0.1.0 && git -C ../../ako-film-frontend checkout v0.1.0 && docker compose … up -d --build` |

Secrets live only in `deploy/.env` on the server — never commit it.
