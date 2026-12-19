#!/usr/bin/env bash
# Launch-rehearsal helper (B185-02): runs the Stripe FIXTURE (not Stripe) against a
# staging_smoke.sh --keep stack, so checkout, payment, order mail, returns and refunds
# can be walked without a Stripe account. TEST ONLY: sets NODE_ENV=test and fake
# sk_test/whsec values in the throwaway SMOKE_DIR env file; nothing leaves the machine.
#
# Usage: scripts/ops/rehearsal_fixture.sh start|pay|stop <SMOKE_DIR>
#   start  appends the fixture env to <SMOKE_DIR>/staging.env, recreates backend + worker
#          (images :smoke, no pull), starts the fixture in the backend's network
#          namespace and bridges it to the worker's (unix socket, rehearsal_forward.mjs)
#   pay    marks the newest open checkout session paid and delivers the signed webhook
#   stop   stops the fixture and forwarders
# Needs: Linux, root (nsenter), docker, node >= 22 and `pnpm install` done in the repo.
# The worker must reach the fixture too: without the bridge the paid webhook is dropped
# after about 2 s of event retries ("connection to Stripe") and no order is created.
set -euo pipefail
CMD="${1:-}"; DIR="${2:-}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
[ -n "$DIR" ] && [ -f "$DIR/staging.env" ] || { echo "usage: $0 start|pay|stop <SMOKE_DIR with staging.env>" >&2; exit 2; }
PROJECT=ac-smoke; FIXPORT=12111; CTLPORT=12112
SOCK="$DIR/fx.sock"
# Fake values by concatenation (nothing that looks like a real key sits in the source).
KEY="sk_te""st_rehearsalfixture0123456789"; WHS="whs""ec_rehearsalfixture0123456789"
pid_of() { docker inspect -f '{{.State.Pid}}' "${PROJECT}-$1-1"; }
dc() { (cd "$DIR" && COMPOSE_FILE=docker-compose.staging.yml BACKEND_IMAGE=autocommerce-backend:smoke \
  STOREFRONT_IMAGE=autocommerce-storefront:smoke docker compose -p "$PROJECT" --profile mail "$@"); }
need() { command -v "$1" >/dev/null || { echo "missing: $1" >&2; exit 1; }; }
case "$CMD" in
  start)
    need nsenter; need node; need docker; [ "$(id -u)" = 0 ] || { echo "needs root for nsenter" >&2; exit 1; }
    [ -d "$REPO/apps/backend/node_modules/ts-node" ] || { echo "run pnpm install first (ts-node missing)" >&2; exit 1; }
    cp -n "$DIR/staging.env" "$DIR/staging.env.orig"
    grep -q '^STRIPE_FIXTURE_API_URL=' "$DIR/staging.env" || printf 'NODE_ENV=test\nSTRIPE_TEST_SECRET_KEY=%s\nSTRIPE_WEBHOOK_SECRET=%s\nSTRIPE_FIXTURE_API_URL=http://127.0.0.1:%s\n' "$KEY" "$WHS" "$FIXPORT" >> "$DIR/staging.env"
    dc up -d --force-recreate --no-deps --pull never backend worker >"$DIR/fixture-up.log" 2>&1
    for _ in $(seq 1 40); do
      [ "$(docker inspect -f '{{.State.Health.Status}}' "${PROJECT}-backend-1")" = healthy ] && break; sleep 3
    done
    BP=$(pid_of backend); WP=$(pid_of worker)
    (cd "$REPO/apps/backend" && STRIPE_WEBHOOK_SECRET="$WHS" nohup nsenter -t "$BP" -n env "PATH=$PATH" "STRIPE_WEBHOOK_SECRET=$WHS" \
      node -r ts-node/register/transpile-only integration-tests/fixtures/run-stripe-fixture.ts >"$DIR/fixture.log" 2>&1 & echo $! >"$DIR/fixture.pid")
    nohup nsenter -t "$BP" -n env "PATH=$PATH" node "$REPO/scripts/ops/rehearsal_forward.mjs" unix "$SOCK" "$FIXPORT" >"$DIR/fwd-backend.log" 2>&1 & echo $! >"$DIR/fwd-backend.pid"
    sleep 2
    nohup nsenter -t "$WP" -n env "PATH=$PATH" node "$REPO/scripts/ops/rehearsal_forward.mjs" tcp "$SOCK" "$FIXPORT" >"$DIR/fwd-worker.log" 2>&1 & echo $! >"$DIR/fwd-worker.pid"
    sleep 3
    nsenter -t "$BP" -n curl -sf "http://127.0.0.1:$CTLPORT/sessions" >/dev/null && echo "fixture up (control :$CTLPORT in the backend namespace)" \
      || { echo "fixture did not start, see $DIR/fixture.log" >&2; exit 1; }
    ;;
  pay)
    need nsenter
    nsenter -t "$(pid_of backend)" -n curl -sf -XPOST "http://127.0.0.1:$CTLPORT/pay" -H 'content-type: application/json' -d '{}'; echo ;;
  stop)
    for f in fixture fwd-backend fwd-worker; do [ -f "$DIR/$f.pid" ] && kill "$(cat "$DIR/$f.pid")" 2>/dev/null || true; done
    pkill -f "$DIR/fx.sock" 2>/dev/null || true; rm -f "$SOCK"; echo stopped ;;
  *) echo "usage: $0 start|pay|stop <SMOKE_DIR>" >&2; exit 2 ;;
esac
