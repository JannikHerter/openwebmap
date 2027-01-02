# Places service image. Build from the repository root:
#   docker build -f infra/places/Dockerfile .
FROM node:24-slim

RUN npm install -g pnpm@12.21.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/places/package.json apps/places/
RUN pnpm install --frozen-lockfile --prod --filter @openwebmap/places...

COPY packages/shared packages/shared
COPY apps/places/src apps/places/src
# PLACES_FUEL_EXAMPLE uses these two hand-written samples.
COPY apps/places/test/fixtures/mtsk-prices.xml apps/places/test/fixtures/mtsk-stations.xml apps/places/test/fixtures/

ENV NODE_ENV=production
# Heap cap and the size of the space for new objects. Without them V8 sizes both from the host's
# RAM and lets garbage pile up. Compose sets the cap from PLACES_HEAP_MB
# (docs/hosting.md#places-memory).
ENV NODE_OPTIONS="--max-old-space-size=384 --max-semi-space-size=16"
# glibc raises this threshold (128 kB at the start) each time a bigger buffer is freed. Later
# buffers then come from the malloc heap, whose holes stay with the process: ~90 MB more memory.
# Set, it stays, and bigger buffers go back to the system (docs/hosting.md#places-memory).
ENV MALLOC_MMAP_THRESHOLD_=131072
EXPOSE 8091
# Node runs the TypeScript sources directly (type stripping), no build step needed.
CMD ["node", "apps/places/src/main.ts"]
