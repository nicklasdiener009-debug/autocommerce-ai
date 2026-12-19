#!/usr/bin/env bash
# One-command proof that the private staging stack boots from a clean checkout
# (AG-015-20). Builds both images, generates throwaway secrets in a temp dir,
# runs migrations and the demo seed (twice, to prove idempotency), starts the
# whole docker-compose.staging.yml stack and checks it. Everything runs with
# fake secrets, Stripe is NOT configured (no key, no webhook, no network
# calls to Stripe), and nothing is deployed. Docs: docs/operations/staging-bootstrap.md
#
# Usage: scripts/ops/staging_smoke.sh [--keep] [--skip-build] [--fixture-stripe] [--synthetic-supplier]
#   --keep        leave the stack running afterwards (default: remove it, volumes too)
#   --fixture-stripe  implies --keep; after the checks start the Stripe FIXTURE (test only, see
#                 scripts/ops/rehearsal_fixture.sh) so a launch rehearsal can pay without Stripe
#   --skip-build  reuse the backend image autocommerce-backend:smoke (the storefront is
#                 always rebuilt: it bakes in the publishable key, which is new on every run)
# Env: DOCKER_EXTRA_CA=/path/ca.pem   CA bundle for builds behind a TLS-intercepting proxy
#      DOCKER_BUILD_PROXY=http://host:port  build-time proxy (host network), never baked into the image
#      SMOKE_DIR=/path                work dir, must not exist yet (default: mktemp); removed unless --keep
set -euo pipefail

KEEP=0; SKIP_BUILD=0; FIXTURE=0; SYNSUP=0
for a in "$@"; do
  case "$a" in
    --keep) KEEP=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --fixture-stripe) FIXTURE=1; KEEP=1 ;;
    --synthetic-supplier) SYNSUP=1 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# Only ever delete a directory this script created itself.
if [ -n "${SMOKE_DIR:-}" ]; then
  [ ! -e "$SMOKE_DIR" ] || { echo "SMOKE_DIR $SMOKE_DIR already exists; refusing to use or delete it" >&2; exit 2; }
  mkdir -p "$SMOKE_DIR"
else
  SMOKE_DIR="$(mktemp -d /tmp/ac-staging-smoke.XXXXXX)"
fi
PROJECT=ac-smoke
BACKEND_IMAGE=autocommerce-backend:smoke
STOREFRONT_IMAGE=autocommerce-storefront:smoke
PASS=0; FAIL=0

ok()   { PASS=$((PASS + 1)); echo "  PASS  $*"; }
bad()  { FAIL=$((FAIL + 1)); echo "  FAIL  $*"; }
step() { echo; echo "== $*"; }
die()  { echo "STAGING SMOKE FAILED: $*" >&2; exit 1; }
check() { # check "label" command...
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then ok "$label"; else bad "$label"; fi
}
dc() { (cd "$SMOKE_DIR" && COMPOSE_FILE=docker-compose.staging.yml BACKEND_IMAGE=$BACKEND_IMAGE \
  STOREFRONT_IMAGE=$STOREFRONT_IMAGE docker compose -p "$PROJECT" "$@"); }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$1" || true; }

cleanup() {
  if [ "$KEEP" = 1 ]; then
    echo; echo "Stack left running (project $PROJECT, files in $SMOKE_DIR)."
    echo "Remove: (cd $SMOKE_DIR && COMPOSE_FILE=docker-compose.staging.yml docker compose -p $PROJECT --profile mail down -v) && rm -rf $SMOKE_DIR"
    return
  fi
  dc --profile mail down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$SMOKE_DIR"
}
trap cleanup EXIT

step "0. Preflight"
command -v docker >/dev/null || die "docker is not installed"
docker info >/dev/null 2>&1 || die "the Docker daemon is not running (cloud container: start it with 'dockerd &' as root)"
command -v curl >/dev/null || die "curl is required"
command -v openssl >/dev/null || die "openssl is required"
for p in 8000 9000 8025; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then die "port $p on 127.0.0.1 is already in use (stop the other stack first)"; fi
done
ok "docker daemon, curl, openssl, ports 8000/9000/8025 free"

step "1. Build images (from the clean checkout at $(git -C "$REPO" rev-parse --short HEAD))"
SECRET_ARGS=()
[ -n "${DOCKER_EXTRA_CA:-}" ] && SECRET_ARGS=(--secret "id=extra_ca,src=$DOCKER_EXTRA_CA")
# Behind a local egress proxy (cloud sessions): DOCKER_BUILD_PROXY=http://127.0.0.1:PORT
# builds on the host network and passes the proxy to RUN steps (not stored in the image).
if [ -n "${DOCKER_BUILD_PROXY:-}" ]; then
  SECRET_ARGS+=(--network host --build-arg "HTTPS_PROXY=$DOCKER_BUILD_PROXY" --build-arg "HTTP_PROXY=$DOCKER_BUILD_PROXY" \
    --build-arg "https_proxy=$DOCKER_BUILD_PROXY" --build-arg "http_proxy=$DOCKER_BUILD_PROXY")
fi
if [ "$SKIP_BUILD" = 0 ]; then
  docker build ${SECRET_ARGS[@]+"${SECRET_ARGS[@]}"} -f "$REPO/apps/backend/Dockerfile" -t "$BACKEND_IMAGE" "$REPO" >"$SMOKE_DIR/backend-build.log" 2>&1 \
    || die "backend image build failed (log: $SMOKE_DIR/backend-build.log)"
  ok "backend image built"
else
  docker image inspect "$BACKEND_IMAGE" >/dev/null 2>&1 || die "--skip-build but $BACKEND_IMAGE does not exist"
  ok "backend image reused"
fi

step "2. Throwaway secrets and env files in $SMOKE_DIR"
mkdir -p "$SMOKE_DIR/secrets"; chmod 700 "$SMOKE_DIR"
cp "$REPO/docker-compose.staging.yml" "$REPO/Caddyfile.staging" "$SMOKE_DIR/"
( umask 077
  cd "$SMOKE_DIR"
  openssl rand -hex 24 | tr -d '\n' > secrets/postgres_password
  openssl rand -hex 24 | tr -d '\n' > secrets/redis_password
  sed -e "s/REPLACE_POSTGRES_PASSWORD/$(cat secrets/postgres_password)/" \
      -e "s/REPLACE_REDIS_PASSWORD/$(cat secrets/redis_password)/" \
      "$REPO/docs/operations/staging/staging.env.example" > staging.env
  # Every REPLACE_RANDOM_64_HEX placeholder gets its own fresh value, so a
  # secret added to the example later is covered too (B131-04: the run
  # failed on CHECKOUT_RETURN_SECRET, added after this list was written).
  while grep -q 'REPLACE_RANDOM_64_HEX' staging.env; do
    sed -i "0,/REPLACE_RANDOM_64_HEX/s//$(openssl rand -hex 32)/" staging.env
  done
  # No Stripe at all in the smoke run (checkout is out of scope here).
  sed -i '/^STRIPE_TEST_SECRET_KEY=/d; /^STRIPE_WEBHOOK_SECRET=/d' staging.env
  cp "$REPO/docs/operations/staging/storefront.env.example" storefront.env
  printf 'STRIPE_API_KEY=sk_test_smoke_placeholder\n' > stripe-cli.env
)
check "compose file parses (default and all profiles)" dc --profile mail --profile stripe config -q
check "Caddyfile validates" docker run --rm -v "$SMOKE_DIR/Caddyfile.staging:/etc/caddy/Caddyfile:ro" \
  "$(grep -o 'caddy:2-alpine@sha256:[0-9a-f]*' "$REPO/docker-compose.staging.yml")" caddy validate --config /etc/caddy/Caddyfile

step "3. Postgres and Redis, migrations, demo seed (twice)"
dc up -d --wait postgres redis >/dev/null 2>&1 || die "postgres/redis did not become healthy"
ok "postgres and redis healthy"
dc run --rm backend npx --no-install medusa db:migrate >"$SMOKE_DIR/migrate.log" 2>&1 \
  && grep -q "Migration scripts completed" "$SMOKE_DIR/migrate.log" && ok "db:migrate completed" \
  || die "db:migrate failed (see $SMOKE_DIR/migrate.log)"
SEED_ENV=(); [ "$SYNSUP" = 1 ] && SEED_ENV=(-e SEED_SYNTHETIC_SUPPLIER=1)
dc run --rm "${SEED_ENV[@]}" backend npx --no-install medusa exec ./src/scripts/seed-demo.js >"$SMOKE_DIR/seed1.log" 2>&1 || die "seed run 1 failed"
PK=$(grep -o 'pk_[A-Za-z0-9]*' "$SMOKE_DIR/seed1.log" | head -1)
[ -n "$PK" ] || die "seed printed no publishable key"
PK2=$(sed -n 's/.*store2_publishable_key=\(pk_[A-Za-z0-9]*\).*/\1/p' "$SMOKE_DIR/seed1.log" | head -1)
[ -n "$PK2" ] && [ "$PK2" != "$PK" ] || die "seed printed no distinct publishable key for the second store"
ok "seed run 1 created two demo stores (two distinct publishable keys)"
dc run --rm "${SEED_ENV[@]}" backend npx --no-install medusa exec ./src/scripts/seed-demo.js >"$SMOKE_DIR/seed2.log" 2>&1 || die "seed run 2 failed"
grep -q "$PK" "$SMOKE_DIR/seed2.log" && grep -q "$PK2" "$SMOKE_DIR/seed2.log" && grep -q 'created={}' "$SMOKE_DIR/seed2.log" \
  && ok "seed run 2 idempotent (created={}, same two keys)" || bad "seed run 2 not idempotent"
if [ "$SYNSUP" = 1 ]; then
  grep -q 'synthetic supplier demo-synthetic: [1-9][0-9]* offers' "$SMOKE_DIR/seed1.log" \
    && grep -q 'synthetic supplier demo-synthetic: [1-9][0-9]* offers' "$SMOKE_DIR/seed2.log" \
    && ok "synthetic supplier offers seeded and idempotent (test only)" || bad "synthetic supplier seed missing"
fi

step "4. Storefront image (Next.js inlines the key at build time)"
sed -i "s/^NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=.*/NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=$PK/" "$SMOKE_DIR/storefront.env"
docker build ${SECRET_ARGS[@]+"${SECRET_ARGS[@]}"} -f "$REPO/apps/storefront/Dockerfile" \
  --build-arg NEXT_PUBLIC_MEDUSA_BACKEND_URL=http://backend:9000 \
  --build-arg "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=$PK" \
  -t "$STOREFRONT_IMAGE" "$REPO" >"$SMOKE_DIR/storefront-build.log" 2>&1 \
  || die "storefront image build failed (log: $SMOKE_DIR/storefront-build.log; next/font needs fonts.googleapis.com)"
ok "storefront production build (key baked in)"

step "5. Start the full stack (backend, worker, storefront, caddy, postgres, redis, mailpit)"
# A pull can hit the Docker Hub rate limit; retry once.
dc --profile mail up -d --wait >"$SMOKE_DIR/up.log" 2>&1 || { sleep 20; dc --profile mail up -d --wait >"$SMOKE_DIR/up.log" 2>&1; } \
  || { cat "$SMOKE_DIR/up.log" >&2; die "stack did not become healthy"; }
UNHEALTHY=$(dc --profile mail ps --format '{{.Service}}={{.Health}}' | grep -v '=healthy' || true)
[ -z "$UNHEALTHY" ] && ok "all 7 services healthy" || bad "not healthy: $UNHEALTHY"

step "6. Checks through Caddy (loopback ports)"
[ "$(curl -s --max-time 20 http://127.0.0.1:9000/health)" = "OK" ] && ok "backend /health = OK" || bad "backend /health"
# /ready (AG-015-10/-21) checks Postgres, Redis and the event queue: 200 and
# every check "ok" (or "skipped"); the response carries an x-request-id.
READY=$(curl -s -D "$SMOKE_DIR/ready.headers" --max-time 20 http://127.0.0.1:9000/ready || true)
[ "$(head -1 "$SMOKE_DIR/ready.headers" | tr -d '\r' | awk '{print $2}')" = 200 ] \
  && ! echo "$READY" | grep -q '"fail"' && echo "$READY" | grep -q '"ready":true' && echo "$READY" | grep -q '"postgres":"ok"' \
  && ok "backend GET /ready = 200, postgres ok" || bad "backend GET /ready ($READY)"
grep -qi '^x-request-id: ' "$SMOKE_DIR/ready.headers" && ok "/ready response has x-request-id" || bad "/ready x-request-id header"
REG=$(curl -s --max-time 20 -H "x-publishable-api-key: $PK" http://127.0.0.1:9000/store/regions)
echo "$REG" | grep -q Nederland && echo "$REG" | grep -q Deutschland && ok "Store API: regions Nederland + Deutschland (DB read)" || bad "Store API regions"
curl -s --max-time 20 -H "x-publishable-api-key: $PK" "http://127.0.0.1:9000/store/products?limit=1" | grep -q '"products":\[{' \
  && ok "Store API: products published" || bad "Store API products"
# Two stores: each key sees its own channel's products and its own prices.
# Region NL id comes from the first store's regions (shared by both stores).
NLID=$(echo "$REG" | python3 -c 'import json,sys
print(next((r["id"] for r in json.load(sys.stdin).get("regions", []) if r.get("name") == "Nederland"), ""))')
[ -n "$NLID" ] || bad "Nederland region id not found"
store_products() { # key -> "handle:amount" lines (Store API, NL region, calculated price)
  curl -s --max-time 30 -H "x-publishable-api-key: $1" \
    "http://127.0.0.1:9000/store/products?limit=50&region_id=$NLID&country_code=nl&fields=handle,*variants.calculated_price" \
  | python3 -c 'import json,sys
for p in json.load(sys.stdin).get("products", []):
    print(p["handle"] + ":" + str(p["variants"][0]["calculated_price"]["calculated_amount"]))'
}
P1=$(store_products "$PK"); P2=$(store_products "$PK2")
[ "$(echo "$P1" | grep -c .)" -ge 7 ] && ok "store 1 key: $(echo "$P1" | grep -c .) products" || bad "store 1 products ($P1)"
[ "$(echo "$P2" | grep -c .)" = 5 ] && ! echo "$P2" | grep -qE 'demo-(cap|socks):' \
  && ok "store 2 key: its own 5 products (no cap, no socks)" || bad "store 2 products ($P2)"
[ "$(echo "$P1" | grep '^demo-mug:' | cut -d: -f2)" = 12.95 ] && [ "$(echo "$P2" | grep '^demo-mug:' | cut -d: -f2)" = 14.25 ] \
  && ok "store prices differ per store (demo-mug 12.95 vs 14.25)" || bad "store prices (mug: '$(echo "$P1" | grep '^demo-mug:')' vs '$(echo "$P2" | grep '^demo-mug:')')"
[ "$(code http://127.0.0.1:9000/app)" = 200 ] && ok "admin /app 200" || bad "admin /app"
[ "$(code http://127.0.0.1:8000/nl)" = 200 ] && ok "storefront /nl 200" || bad "storefront /nl"
[ "$(code http://127.0.0.1:8000/de)" = 200 ] && ok "storefront /de 200" || bad "storefront /de"
[ "$(code http://127.0.0.1:8025/)" = 200 ] && ok "mail catcher UI 200" || bad "mail catcher UI"
# Worker mode has no HTTP server and may not print "Server is ready" (B181-07 G1): it is
# up when its container is healthy, or when it logs readiness or has started processing events.
WSTATE="$(docker inspect -f '{{.State.Health.Status}}' "${PROJECT}-worker-1" 2>/dev/null || true)"
{ [ "$WSTATE" = healthy ] || dc logs worker 2>&1 | grep -qiE "Server is ready|Processing .* subscribers"; } \
  && ok "worker started (healthy or processing events, worker mode)" || bad "worker did not start (health: ${WSTATE:-unknown})"
[ "$(dc --profile mail ps --format '{{.Service}} {{.State}}' | grep -c ' running')" = 7 ] && ok "all 7 containers running (incl. mailpit)" || bad "a container is not running"
RESTARTS=$(for c in $(dc --profile mail ps -q); do docker inspect -f '{{.RestartCount}}' "$c"; done | awk '{s+=$1} END{print s+0}')
[ "$RESTARTS" = 0 ] && ok "restart count 0 (incl. mailpit)" || bad "containers restarted $RESTARTS times"

step "7. Container hardening (B131-04)"
for IMG in "$BACKEND_IMAGE" "$STOREFRONT_IMAGE"; do
  [ "$(docker run --rm --entrypoint id "$IMG" -u)" != 0 ] && ok "$IMG runs as non-root" || bad "$IMG runs as root"
  docker run --rm --entrypoint sh "$IMG" -c 'test ! -w /app && test ! -w /app/package.json' \
    && ok "$IMG code not writable by the runtime user" || bad "$IMG code writable by the runtime user"
  # No secret-looking values baked into layers or the image environment.
  if { docker history --no-trunc --format '{{.CreatedBy}}' "$IMG"; docker image inspect -f '{{json .Config.Env}}' "$IMG"; } \
    | grep -Eiq 'sk_(test|live)_|rk_(test|live)_|whsec_|(PASSWORD|SECRET)=[^"$ ]'; then
    bad "$IMG has a secret-looking value in a layer or ENV"
  else ok "$IMG: no secrets in layers or ENV"; fi
  [ -n "$(docker image inspect -f '{{if .Config.Healthcheck}}yes{{end}}' "$IMG")" ] \
    && ok "$IMG has a HEALTHCHECK" || bad "$IMG has no HEALTHCHECK"
done
for svc in backend worker storefront caddy; do
  c=$(dc --profile mail ps -q "$svc")
  [ "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$c")" = true ] \
    && ok "$svc root file system read-only" || bad "$svc root file system writable"
done
for c in $(dc --profile mail ps -q); do
  n=$(docker inspect -f '{{.Name}}' "$c")
  [ "$(docker inspect -f '{{.HostConfig.LogConfig.Type}} {{index .HostConfig.LogConfig.Config "max-size"}}' "$c")" = "json-file 10m" ] \
    && ok "$n log rotation (json-file 10m)" || bad "$n log rotation missing"
  [ "$(docker inspect -f '{{.HostConfig.Memory}}' "$c")" != 0 ] && ok "$n memory limit" || bad "$n no memory limit"
  [ "$(docker inspect -f '{{.HostConfig.PidsLimit}}' "$c")" -gt 0 ] 2>/dev/null && ok "$n pids limit" || bad "$n no pids limit"
  [ "$(docker inspect -f '{{index .HostConfig.SecurityOpt 0}}' "$c")" = "no-new-privileges:true" ] \
    && ok "$n no-new-privileges" || bad "$n may gain privileges"
done

echo
echo "RESULT: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ] || { echo "STAGING SMOKE FAILED" >&2; exit 1; }
echo "STAGING SMOKE OK"
if [ "$FIXTURE" = 1 ]; then
  "$REPO/scripts/ops/rehearsal_fixture.sh" start "$SMOKE_DIR"
fi
