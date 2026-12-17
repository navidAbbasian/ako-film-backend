# Edge server (Iran) — cache + CCloud proxy

```
viewer ─HTTPS─▶ [edge: caddy → nginx cache] ─HTTPS─▶ [main server abroad]
                       └─ tinyproxy ◀── main server (CCloud, Iran-only hosts)
```

What it does:
- **HLS segments** are cached by path (the viewer's token is not part of the
  key): a film crosses the international link once, then every viewer gets it
  at domestic speed. Each request is still checked: nginx asks the main server
  (`/api/edge/auth`) whether the viewer's token is valid for that film and
  caches the answer for 5 minutes.
- **File bytes** (direct MP4 playback) are cached in 8 MB slices. Whole-file
  downloads (`?dl=1`) pass through uncached.
- **Site assets** (`/_next/static`, images) are cached for weeks.
- Pages, API calls and live streams pass straight through.
- **tinyproxy** lets the main server reach CCloud's Iran-only file hosts.

## Setup

1. **DNS:** `PUBLIC_DOMAIN` (what users open) → this server's IP.
   The main server keeps its own domain (`ORIGIN_HOST`).
2. On this server (Docker + Compose installed, ports 80/443 open, and
   `PROXY_PORT` open **only** to the main server's IP in the firewall):
   ```bash
   git clone https://github.com/navidAbbasian/ako-film-backend.git
   cd ako-film-backend/deploy/edge
   cp .env.example .env && nano .env      # PUBLIC_DOMAIN, ORIGIN_HOST, cache size
   nano tinyproxy.conf                    # Allow <main server IP>
   mkdir -p /srv/ako-cache
   docker compose up -d
   ./check.sh https://$PUBLIC_DOMAIN      # must print "Edge looks safe."
   ```
3. On the **main server**, in `deploy/.env`:
   ```
   PUBLIC_DOMAIN=<same as above>
   EDGE_IPS=<this edge server's public IP>
   CCLOUD_ENABLED=true
   CCLOUD_PROXY_URL=http://<this edge server's IP>:8888
   ```
   then `docker compose -f docker-compose.prod.yml up -d`.

## Checking it works

- `curl -sI "https://$PUBLIC_DOMAIN/_next/static/…" | grep X-Edge-Cache` → `HIT` on the second request.
- Cache usage: `du -sh /srv/ako-cache/*`.
- If Let's Encrypt can't be reached from the server, put a certificate in the
  Caddyfile (`tls /path/cert.pem /path/key.pem`).

Several edge servers can run side by side (DNS round-robin or one per ISP);
list all their IPs in `EDGE_IPS` on the main server.
