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
EXPOSE 8091
# Node runs the TypeScript sources directly (type stripping), no build step needed.
CMD ["node", "apps/places/src/main.ts"]
