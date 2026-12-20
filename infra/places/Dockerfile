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
COPY apps/places apps/places

ENV NODE_ENV=production
# Heap cap. Measured: ~90 MB live (the charging feeds ~75 MB); re-parsing the German register
# while the old copy is still served needs ~220 MB; parse times are unchanged at this cap.
# Without a cap V8 sizes the heap from the host's RAM and lets garbage pile up.
# Compose sets it from PLACES_HEAP_MB (docs/hosting.md: cap ≈ 3.5 × the live heap).
ENV NODE_OPTIONS=--max-old-space-size=384
# glibc raises this threshold (128 kB at the start) each time a bigger buffer is freed. Later
# buffers then come from the malloc heap, whose holes stay with the process: ~90 MB more memory.
# Set, it stays, and bigger buffers go back to the system (docs/hosting.md#places-memory).
ENV MALLOC_MMAP_THRESHOLD_=131072
EXPOSE 8091
# Node runs the TypeScript sources directly (type stripping), no build step needed.
CMD ["node", "apps/places/src/main.ts"]
