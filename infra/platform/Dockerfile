# The service for other websites (apps/platform).
# Build from the repository root:
#   docker build -f infra/platform/Dockerfile .
FROM node:24-slim

RUN npm install -g pnpm@12.21.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/platform/package.json apps/platform/
RUN pnpm install --frozen-lockfile --prod --filter @openwebmap/platform...
COPY packages/shared packages/shared
COPY apps/platform/src apps/platform/src

# (a volume mounted here belongs to the user it belongs to in the image)
RUN mkdir /srv/kept && chown node /srv/kept
ENV NODE_ENV=production COMPAT_KEPT_DIR=/srv/kept
USER node
EXPOSE 8098
CMD ["node", "apps/platform/src/main.ts"]
