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
COPY apps/traffic apps/traffic

ENV NODE_ENV=production
EXPOSE 8090
# Node runs the TypeScript sources directly (type stripping), no build step needed.
CMD ["node", "apps/traffic/src/main.ts"]
