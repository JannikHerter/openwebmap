# The service for other websites (apps/platform) with the built compatibility layer in it.
# Build from the repository root:
#   docker build -f infra/platform/Dockerfile .
FROM node:24-slim AS compat

RUN npm install -g pnpm@12.21.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/compat/package.json packages/compat/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @openwebmap/compat... --filter @openwebmap/web...
COPY packages/shared packages/shared
COPY packages/compat packages/compat
COPY apps/web apps/web
RUN pnpm --filter @openwebmap/compat build

FROM node:24-slim

RUN npm install -g pnpm@12.21.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/platform/package.json apps/platform/
RUN pnpm install --frozen-lockfile --prod --filter @openwebmap/platform...
COPY packages/shared packages/shared
COPY apps/platform/src apps/platform/src
COPY --from=compat /app/packages/compat/dist compat

# (a volume mounted here belongs to the user it belongs to in the image)
RUN mkdir /srv/kept && chown node /srv/kept
ENV NODE_ENV=production COMPAT_DIR=/app/compat COMPAT_KEPT_DIR=/srv/kept
USER node
EXPOSE 8098
CMD ["node", "apps/platform/src/main.ts"]
