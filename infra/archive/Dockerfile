# The feed archive's recorder (apps/archive, ADR 0024). Build from the repository root:
#   docker build -f infra/archive/Dockerfile .
FROM node:24-slim

RUN npm install -g pnpm@12.21.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/archive/package.json apps/archive/
RUN pnpm install --frozen-lockfile --prod --filter @openwebmap/archive...

COPY packages/shared packages/shared
COPY apps/archive/src apps/archive/src

ENV NODE_ENV=production
# A round reads a few MB of answers and packs them, then nothing happens for a minute: give that
# back to the system instead of keeping it (as in infra/transit/Dockerfile)
ENV MALLOC_ARENA_MAX=2 \
  MALLOC_MMAP_THRESHOLD_=131072 \
  MALLOC_TRIM_THRESHOLD_=131072
ENV NODE_OPTIONS="--max-old-space-size=192 --max-semi-space-size=8"
EXPOSE 8097
# Node runs the TypeScript sources directly (type stripping), no build step needed.
CMD ["node", "apps/archive/src/main.ts"]
