# Traffic service image. Build from the repository root:
#   docker build -f infra/traffic/Dockerfile .
FROM node:24-slim

RUN npm install -g pnpm@12.21.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/valhalla-traffic/package.json packages/valhalla-traffic/
COPY apps/traffic/package.json apps/traffic/
RUN pnpm install --frozen-lockfile --prod --filter @openwebmap/traffic...

COPY packages/shared packages/shared
COPY packages/valhalla-traffic packages/valhalla-traffic
COPY apps/traffic/src apps/traffic/src

ENV NODE_ENV=production
# Heap cap. Measured (DE+NL+BE+LU feeds): ~145 MB live, up to ~400 MB committed during the NDW
# polls. Without a cap V8 sizes the heap from the host's RAM; below ~450 MB it collects so
# often that a poll costs up to twice the CPU (384 MB: 2x, 256 MB: 8x).
# Compose sets it from TRAFFIC_HEAP_MB (docs/hosting.md: cap ≈ 3.5 × the live heap).
ENV NODE_OPTIONS=--max-old-space-size=512
# Two malloc arenas instead of up to eight per core: with the writer's thread every arena keeps
# freed memory of its own (docs/research/2026-12-traffic-scaling.md).
ENV MALLOC_ARENA_MAX=2
EXPOSE 8090
# Node runs the TypeScript sources directly (type stripping), no build step needed.
CMD ["node", "apps/traffic/src/main.ts"]
