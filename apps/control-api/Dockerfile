FROM node:24-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/authentication/package.json ./packages/authentication/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/database/package.json ./packages/database/
COPY packages/observability/package.json ./packages/observability/
COPY packages/policy-core/package.json ./packages/policy-core/
COPY packages/rate-limiter/package.json ./packages/rate-limiter/
COPY packages/redis/package.json ./packages/redis/
COPY packages/resilience/package.json ./packages/resilience/
COPY packages/routing/package.json ./packages/routing/
COPY apps/control-api/package.json ./apps/control-api/

RUN pnpm install --frozen-lockfile --prod --filter @gateforge/control-api...

COPY packages/authentication/src ./packages/authentication/src
COPY packages/contracts/src ./packages/contracts/src
COPY packages/database/src ./packages/database/src
COPY packages/observability/src ./packages/observability/src
COPY packages/policy-core/src ./packages/policy-core/src
COPY packages/rate-limiter/src ./packages/rate-limiter/src
COPY packages/redis/src ./packages/redis/src
COPY packages/resilience/src ./packages/resilience/src
COPY packages/routing/src ./packages/routing/src
COPY migrations ./migrations
COPY apps/control-api/src ./apps/control-api/src

FROM node:24-alpine AS runtime
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
            /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.cache

WORKDIR /app
COPY --from=builder --chown=node:node /app /app

USER node
ENV NODE_ENV=production
EXPOSE 8090
CMD ["node", "apps/control-api/src/index.js"]
