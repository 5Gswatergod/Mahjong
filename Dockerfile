# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:22-alpine@sha256:c610fcdfb1d5b4740dd70c284ed3cb16bb857e0f7166196e36a5501df7a3aa32
FROM ${NODE_IMAGE} AS deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/game-core/package.json packages/game-core/package.json
COPY packages/shared/package.json packages/shared/package.json

RUN npm ci

FROM deps AS build
WORKDIR /app

COPY tsconfig.base.json ./
COPY apps apps
COPY packages packages
COPY assets assets
COPY scripts scripts

RUN npm run typecheck
RUN npm run test
RUN npm run build

FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/game-core/package.json packages/game-core/package.json
COPY packages/shared/package.json packages/shared/package.json

RUN npm ci --omit=dev --workspace apps/server --include-workspace-root=false \
  && npm cache clean --force

FROM ${NODE_IMAGE} AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4000
ENV STATIC_DIR=/app/apps/web/dist

RUN apk upgrade --no-cache \
  && addgroup -S nodejs \
  && adduser -S -G nodejs -h /app appuser \
  && rm -rf /usr/local/lib/node_modules/npm \
    /usr/local/lib/node_modules/corepack \
    /opt/yarn-v* \
  && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY --from=prod-deps --chown=appuser:nodejs /app/node_modules node_modules
COPY --from=prod-deps --chown=appuser:nodejs /app/apps/server/node_modules apps/server/node_modules
COPY --from=build --chown=appuser:nodejs /app/apps/server/package.json apps/server/package.json
COPY --from=build --chown=appuser:nodejs /app/apps/server/dist apps/server/dist
COPY --from=build --chown=appuser:nodejs /app/apps/web/dist apps/web/dist
COPY --from=build --chown=appuser:nodejs /app/packages/shared/package.json packages/shared/package.json
COPY --from=build --chown=appuser:nodejs /app/packages/shared/dist packages/shared/dist
COPY --from=build --chown=appuser:nodejs /app/packages/game-core/package.json packages/game-core/package.json
COPY --from=build --chown=appuser:nodejs /app/packages/game-core/dist packages/game-core/dist
COPY --chown=appuser:nodejs scripts/event-retention.mjs scripts/check-deployment-config.mjs scripts/

USER appuser

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "apps/server/dist/index.js"]
