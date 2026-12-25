# Gateway image with the web app in it: Caddy, infra/caddy/Caddyfile and the built app
# (apps/web/dist, Brotli copies included). For hosts that pull their images instead of
# building (infra/compose.images.yml, docs/hosting.md#deploying); in development the stock
# Caddy image mounts both from the checkout. Build from the repository root:
#   docker build -f infra/gateway/Dockerfile .
FROM node:24-slim AS web

RUN npm install -g pnpm@12.21.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/valhalla-traffic/package.json packages/valhalla-traffic/
COPY apps/web/package.json apps/web/
COPY apps/traffic/package.json apps/traffic/
COPY apps/places/package.json apps/places/
RUN pnpm install --frozen-lockfile --filter @openwebmap/web... --filter @openwebmap/traffic... --filter @openwebmap/places...

COPY packages/shared packages/shared
COPY apps/web apps/web
# what the page /coverage is made from (apps/web/coverage-page.ts)
COPY apps/traffic/src apps/traffic/src
COPY apps/places/src apps/places/src
COPY scripts/data/coverage.ts scripts/data/regions.sh scripts/data/transit-feeds.jsonl scripts/data/transit-feeds.py scripts/data/
RUN pnpm --filter @openwebmap/web build

# the same Caddy as infra/docker-compose.yml (2.11 or newer: `precompressed` in the Caddyfile)
FROM caddy:2.11
COPY infra/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web /app/apps/web/dist /srv/web
