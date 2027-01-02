# Transit service image (walks and shared vehicles for MOTIS' plans). Build from the
# repository root:
#   docker build -f infra/transit/Dockerfile .
FROM node:24-slim

RUN npm install -g pnpm@12.21.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/transit/package.json apps/transit/
RUN pnpm install --frozen-lockfile --prod --filter @openwebmap/transit...

COPY packages/shared packages/shared
COPY apps/transit/src apps/transit/src
COPY apps/transit/scripts apps/transit/scripts

# The realtime feeds' copies (TRANSIT_RT_DIR). Compose mounts a volume here, which gets this
# folder's permissions: the service runs as whichever user owns data/. (Not 1777: after a change
# of the user it couldn't replace the files of the one before.)
RUN mkdir -m 0777 /realtime

ENV NODE_ENV=production
# Freed response buffers go back to the OS sooner: fewer malloc arenas, and large blocks always
# mapped on their own (glibc otherwise raises that limit up to 32 MB as they are freed). With
# all of Europe's sharing systems and plans non-stop: ~520 MB most of the time, not ~620.
ENV MALLOC_ARENA_MAX=2 \
  MALLOC_MMAP_THRESHOLD_=131072 \
  MALLOC_TRIM_THRESHOLD_=131072
# Heap cap, for each of the two threads (the GBFS poller has its own): the sharing systems
# plans use and the car parks, plus a few MB per Valhalla tree while a plan with shared
# vehicles is computed (up to ~16 trees per side). With all of Europe's systems the main
# thread's heap reaches ~150 MB (measured with 16 MB for MAX_BUILT_BYTES in store.ts; 32 MB
# took ~40 MB more) and the poller's ~50 MB. Compose sets it from
# TRANSIT_HEAP_MB (default 256; GET /health shows heapUsed).
ENV NODE_OPTIONS=--max-old-space-size=256
EXPOSE 8096
# Node runs the TypeScript sources directly (type stripping), no build step needed.
CMD ["node", "apps/transit/src/main.ts"]
