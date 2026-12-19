# syntax=docker/dockerfile:1
# AutoCommerce storefront (Next.js) image. Build from the repository root:
#   docker build -f apps/storefront/Dockerfile -t autocommerce-storefront .
# Multi-arch: build natively on arm64 or with docker buildx --platform.
# Optional: --build-arg NODE_IMAGE=<mirror> and --secret id=extra_ca,src=<ca.crt>
# (same as apps/backend/Dockerfile).
# NEXT_PUBLIC_* values are inlined at build time, so pass them as build args.
# Pinned by digest (multi-arch index, linux/amd64 + linux/arm64); update via Dependabot.
ARG NODE_IMAGE=node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1
RUN --mount=type=secret,id=extra_ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca npm install -g pnpm@10.28.0 \
 && npm cache clean --force
WORKDIR /repo

FROM base AS build
ARG NEXT_PUBLIC_MEDUSA_BACKEND_URL=http://localhost:9000
ENV NEXT_PUBLIC_MEDUSA_BACKEND_URL=${NEXT_PUBLIC_MEDUSA_BACKEND_URL}
# Publishable API key of the demo sales channel: a public value, not a secret,
# so a build arg is fine. Never pass backend secrets as build args.
ARG NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=
ENV NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=${NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY}
# Image allow-list (empty = local images only). next.config.ts reads it at build
# time and again when `next start` loads the config, so the runtime stage repeats it.
ARG CATALOGUE_IMAGE_HOSTS=
ENV CATALOGUE_IMAGE_HOSTS=${CATALOGUE_IMAGE_HOSTS}
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/storefront/package.json apps/storefront/package.json
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=secret,id=extra_ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca pnpm install --frozen-lockfile --filter @autocommerce/storefront...
COPY apps/storefront apps/storefront
# next/font downloads Google Fonts at build time, so this step needs network.
RUN --mount=type=secret,id=extra_ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca SSL_CERT_FILE=$([ -f /run/secrets/extra_ca ] && echo /run/secrets/extra_ca || echo /etc/ssl/certs/ca-certificates.crt) \
    pnpm --filter @autocommerce/storefront build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=secret,id=extra_ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca pnpm --filter @autocommerce/storefront deploy --legacy --prod /tmp/deploy \
 && mkdir -p /prod/storefront \
 && mv /tmp/deploy/node_modules /tmp/deploy/package.json /prod/storefront/ \
 && cp -a apps/storefront/.next apps/storefront/public apps/storefront/next.config.ts /prod/storefront/ \
 && mkdir -p /prod/storefront/lib \
 && cp -a apps/storefront/lib/image-hosts.ts /prod/storefront/lib/ \
 && rm -rf /prod/storefront/.next/cache

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=8000 \
    HOSTNAME=0.0.0.0
# Same value as in the build stage: the pages and the image optimizer must agree.
ARG CATALOGUE_IMAGE_HOSTS=
ENV CATALOGUE_IMAGE_HOSTS=${CATALOGUE_IMAGE_HOSTS}
WORKDIR /app
# B131-04: the code stays root-owned (read-only for the runtime user). Only
# .next/cache (image optimizer, fetch cache) is writable; compose mounts a
# tmpfs there and runs the container read_only.
COPY --from=build /prod/storefront /app
RUN mkdir -p /app/.next/cache && chown node:node /app/.next/cache
USER node
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8000)+'/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "exec node_modules/.bin/next start -p ${PORT}"]
