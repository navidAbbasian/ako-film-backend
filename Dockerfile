# syntax=docker/dockerfile:1
# ---------- build ----------
FROM node:26-bookworm-slim AS build
# Native addons (utp-native, node-datachannel…) may need a toolchain.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
RUN npm i -g pnpm@12.29.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig*.json nest-cli.json ./
COPY src ./src
RUN pnpm build && pnpm prune --prod

# ---------- runtime ----------
FROM node:26-bookworm-slim
# ffmpeg/ffprobe: codec probing, remux and transcode for browser playback.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg tini ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=4000 TORRENT_DATA_PATH=/data/torrents
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
RUN mkdir -p /data/torrents && chown -R node:node /data
USER node
EXPOSE 4000 6881/tcp 6881/udp 6882/udp
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
  CMD node -e "fetch('http://127.0.0.1:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
