FROM node:26-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY packages/authentication/package.json ./packages/authentication/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/load-balancer/package.json ./packages/load-balancer/
COPY packages/observability/package.json ./packages/observability/
COPY packages/proxy/package.json ./packages/proxy/
COPY packages/rate-limiter/package.json ./packages/rate-limiter/
COPY packages/redis/package.json ./packages/redis/
COPY packages/resilience/package.json ./packages/resilience/
COPY packages/routing/package.json ./packages/routing/
COPY apps/gateway/package.json ./apps/gateway/

RUN pnpm install --frozen-lockfile --prod --filter @gateforge/gateway...

COPY packages/authentication/src ./packages/authentication/src
COPY packages/contracts/src ./packages/contracts/src
COPY packages/load-balancer/src ./packages/load-balancer/src
COPY packages/observability/src ./packages/observability/src
COPY packages/proxy/src ./packages/proxy/src
COPY packages/rate-limiter/src ./packages/rate-limiter/src
COPY packages/redis/src ./packages/redis/src
COPY packages/resilience/src ./packages/resilience/src
COPY packages/routing/src ./packages/routing/src
COPY apps/gateway/config ./apps/gateway/config
COPY apps/gateway/src ./apps/gateway/src

FROM node:26-alpine AS runtime
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
            /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.cache

WORKDIR /app
COPY --from=builder --chown=node:node /app /app

USER node
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "apps/gateway/src/index.js"]
