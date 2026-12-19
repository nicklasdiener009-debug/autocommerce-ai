# syntax=docker/dockerfile:1
# AutoCommerce backend (Medusa v2) image. Build from the repository root:
#   docker build -f apps/backend/Dockerfile -t autocommerce-backend .
# Multi-arch: build natively on arm64 (Apple Silicon, Oracle Ampere A1) or with
#   docker buildx build --platform linux/amd64,linux/arm64 ...
# The same image runs the API ("server") and background jobs ("worker"):
# set MEDUSA_WORKER_MODE at runtime. Secrets come only from the environment.
#
# NODE_IMAGE can point at a registry mirror when Docker Hub rate-limits pulls,
# e.g. --build-arg NODE_IMAGE=mirror.gcr.io/library/node:26.13.1-bookworm-slim
# Behind a TLS-intercepting proxy, pass its CA without baking it into a layer:
#   --secret id=extra_ca,src=/path/to/ca.crt
# Pinned by digest (multi-arch index, linux/amd64 + linux/arm64); update via Dependabot.
ARG NODE_IMAGE=node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    MEDUSA_DISABLE_TELEMETRY=true \
    NEXT_TELEMETRY_DISABLED=1
# Node 26 no longer ships Corepack; install the pinned pnpm (package.json).
RUN --mount=type=secret,id=extra_ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca npm install -g pnpm@10.28.0 \
 && npm cache clean --force
WORKDIR /repo

# 1. Install the full workspace (dev deps are needed for `medusa build`).
FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/storefront/package.json apps/storefront/package.json
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=secret,id=extra_ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca pnpm install --frozen-lockfile --filter @autocommerce/backend...
COPY apps/backend apps/backend
RUN pnpm --filter @autocommerce/backend build
# Production dependencies only, resolved from the lockfile.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=secret,id=extra_ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca pnpm --filter @autocommerce/backend deploy --legacy --prod /tmp/deploy \
 && mkdir -p /prod/backend \
 && cp -a apps/backend/.medusa/server/. /prod/backend/ \
 && mv /tmp/deploy/node_modules /prod/backend/node_modules

# 2. Minimal runtime image, non-root.
FROM ${NODE_IMAGE} AS runtime
# TZ=UTC: job cron schedules (src/jobs) are written in UTC (B120-03).
ENV NODE_ENV=production \
    MEDUSA_DISABLE_TELEMETRY=true \
    PORT=9000 \
    TZ=UTC
WORKDIR /app
# B131-04: the code stays root-owned (read-only for the runtime user), so a
# compromised process cannot rewrite it. Only static/ (Medusa's local file
# provider) is writable; compose mounts a tmpfs there and runs read_only.
COPY --from=build /prod/backend /app
RUN mkdir -p /app/static && chown node:node /app/static
USER node
EXPOSE 9000
# Medusa's own liveness endpoint. Node's fetch avoids installing curl.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||9000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Migrations are a separate one-off step (see docs/operations), never on start:
#   docker run --rm --env-file ... autocommerce-backend npx medusa db:migrate
CMD ["npx", "--no-install", "medusa", "start"]
