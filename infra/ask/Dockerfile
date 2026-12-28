# "Ask the map" service image. Build from the repository root:
#   docker build -f infra/ask/Dockerfile .
FROM node:24-slim

RUN npm install -g pnpm@12.21.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/ask/package.json apps/ask/
RUN pnpm install --frozen-lockfile --prod --filter @openwebmap/ask...

COPY packages/shared packages/shared
COPY apps/ask/src apps/ask/src

ENV NODE_ENV=production
# (the facts stay in the file, SQLite reads them page by page)
ENV NODE_OPTIONS=--max-old-space-size=192
EXPOSE 8097
# Node runs the TypeScript sources directly (type stripping), no build step needed.
CMD ["node", "apps/ask/src/main.ts"]
