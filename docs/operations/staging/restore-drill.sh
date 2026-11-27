#!/bin/sh
# Restore drill (PROMPT-003 AG-003-01): restores the latest (or a given)
# restic snapshot into a THROWAWAY Postgres container, never into the live
# database, and counts products and orders. Run on the VM from the deploy
# directory. Usage: sh restore-drill.sh [snapshot-id]
set -eu
# RESTIC_DOCKER_ARGS: optional extra docker run args (tests only, e.g. a local repo mount).
cd "${DEPLOY_DIR:-/srv/autocommerce}"
SNAP="${1:-latest}"
PG_IMAGE="postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73"
RESTIC_IMAGE="restic/restic:0.18.1@sha256:39d9072fb5651c80d75c7a811612eb60b4c06b32ffe87c2e9f3c7222e1797e76"
NAME="ac-restore-drill"
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --network none -e POSTGRES_USER=autocommerce \
  -e POSTGRES_DB=autocommerce -e POSTGRES_PASSWORD="$(openssl rand -hex 16)" "$PG_IMAGE" >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
until docker exec "$NAME" pg_isready -U autocommerce -d autocommerce >/dev/null 2>&1; do sleep 1; done
sleep 2
docker run --rm -i --env-file ./backup.env ${RESTIC_DOCKER_ARGS:-} -v restic-cache:/root/.cache/restic \
  "$RESTIC_IMAGE" dump "$SNAP" autocommerce.dump \
  | docker exec -i "$NAME" pg_restore -U autocommerce -d autocommerce --no-owner --exit-on-error
docker exec "$NAME" psql -U autocommerce -d autocommerce -At -c \
  "select 'products='||count(*) from product; select 'orders='||count(*) from \"order\";"
echo "restore drill ok $(date -u +%Y-%m-%dT%H:%M:%SZ) snapshot=$SNAP"
