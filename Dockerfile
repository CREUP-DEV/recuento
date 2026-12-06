# syntax=docker/dockerfile:1.7

FROM node:24 AS base
WORKDIR /app

RUN corepack enable \
  && npm cache clean --force

FROM base AS builder

ARG NUXT_SITE_URL
ARG NUXT_UMAMI_HOST
ARG NUXT_UMAMI_ID
ARG NUXT_UMAMI_TAG

ENV npm_config_nodedir=/usr/local
ENV NUXT_SITE_URL=${NUXT_SITE_URL}
ENV NUXT_UMAMI_HOST=${NUXT_UMAMI_HOST}
ENV NUXT_UMAMI_ID=${NUXT_UMAMI_ID}
ENV NUXT_UMAMI_TAG=${NUXT_UMAMI_TAG}
# Node's default heap is ~1/4 of the RAM it sees (2 GB in an 8 GB WSL/Docker Desktop VM),
# and `nuxt build` runs out of heap below that. Builder stage only: the runtime sets its own.
ENV NODE_OPTIONS=--max-old-space-size=4096

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
  pnpm config set store-dir /pnpm/store \
  && pnpm install --frozen-lockfile

COPY . .

RUN pnpm run build

# Bundles ops/migrate.mjs and ops/start.mjs with their dependencies into
# dist/ops, so the runner needs no node_modules (the Nitro output in .output is
# self-contained).
RUN pnpm run build:ops

# Keep the mutable public upload directory inside the served Nitro output tree.
RUN mkdir -p /app/.output/public/banners

FROM gcr.io/distroless/nodejs24-debian12:nonroot AS runner

# Links the GHCR package to its repository.
LABEL org.opencontainers.image.source="https://github.com/creup-dev/recuento"

WORKDIR /app/.output

# MALLOC_ARENA_MAX=2: glibc otherwise opens a malloc arena per thread (libuv
# workers, sharp), which inflates resident memory well past the V8 heap.
ENV NODE_ENV=production \
  NITRO_PORT=3000 \
  PORT=3000 \
  HOST=0.0.0.0 \
  MALLOC_ARENA_MAX=2 \
  PATH="/nodejs/bin:${PATH}"

USER 1000:1000

COPY --from=builder --chown=1000:1000 /app/.output /app/.output
COPY --from=builder --chown=1000:1000 /app/dist/ops /app/ops
COPY --from=builder --chown=1000:1000 /app/drizzle /app/drizzle

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=3s --retries=3 CMD ["node", "-e", "const port=process.env.NITRO_PORT||process.env.PORT||'3000';fetch('http://127.0.0.1:'+port+'/health').then((response)=>process.exit(response.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["/app/ops/start.mjs"]
