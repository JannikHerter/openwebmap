# Transit service image (walks and shared vehicles for MOTIS' plans). Build from the
# repository root:
#   docker build -f infra/transit/Dockerfile .
FROM node:24-slim

RUN npm install -g pnpm@12.21.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/transit/package.json apps/transit/
RUN pnpm install --frozen-lockfile --prod --filter @openwebmap/transit...

COPY apps/transit apps/transit

ENV NODE_ENV=production
# Heap cap: ~45 MB for the 62 sharing feeds, plus a few MB per Valhalla tree while a plan with
# shared vehicles is computed (up to ~16 trees per side). Compose sets it from TRANSIT_HEAP_MB.
# fewer malloc arenas: freed response buffers go back to the OS sooner
ENV MALLOC_ARENA_MAX=2
ENV NODE_OPTIONS=--max-old-space-size=384
EXPOSE 8096
# Node runs the TypeScript sources directly (type stripping), no build step needed.
CMD ["node", "apps/transit/src/main.ts"]
