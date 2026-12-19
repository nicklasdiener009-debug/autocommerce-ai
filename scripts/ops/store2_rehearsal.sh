#!/usr/bin/env bash
# Second-store onboarding rehearsal (B168-07): runs the HTTP specs that provision a
# second store through the registry, seed two stores, and prove isolation, pause,
# archive and channel guards. Needs the cloud setup (python3 scripts/org/cloud_setup.py,
# source /tmp/ac-env.sh). Test DB only; nothing live, no Stripe, no mail.
# Usage: scripts/ops/store2_rehearsal.sh [log_dir]   (default /tmp/store2-rehearsal)
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOGS="${1:-/tmp/store2-rehearsal}"; mkdir -p "$LOGS"
cd "$ROOT/apps/backend" || exit 2
SPECS=(store-registry store-isolation seed-two-stores store-two-store-regression store-channel-guard store-launch)
fail=0
for s in "${SPECS[@]}"; do
  CI=true pnpm test:integration:http --coverage=false "integration-tests/http/$s.spec.ts" > "$LOGS/$s.log" 2>&1
  rc=$?; [ $rc -eq 0 ] || fail=1
  echo "$s exit=$rc $(grep -aE 'Tests:' "$LOGS/$s.log")"
done
[ $fail -eq 0 ] && echo "STORE2 REHEARSAL OK" || { echo "STORE2 REHEARSAL FAILED (logs in $LOGS)"; exit 1; }
