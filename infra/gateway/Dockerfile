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
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @openwebmap/web...

COPY packages/shared packages/shared
COPY apps/web apps/web
# the commit, for Settings (apps/web/app-version.ts)
ARG OWM_COMMIT
RUN pnpm --filter @openwebmap/web build

# the same Caddy as infra/docker-compose.yml (2.11 or newer: `precompressed` in the Caddyfile)
FROM caddy:2.11
COPY infra/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web /app/apps/web/dist /srv/web
