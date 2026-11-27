#!/bin/sh
# Restore drill (PROMPT-003 AG-003-01, S3-01): restores the latest (or a
# given) restic snapshot into a THROWAWAY Postgres container, never into the
# live database, and fails unless the restore is complete and plausible:
# pg_restore exit 0, at least DRILL_MIN_TABLES tables, at least one product.
# Run on the VM from the deploy directory. Usage: sh restore-drill.sh [snapshot-id]
set -eu
# RESTIC_DOCKER_ARGS: optional extra docker run args (tests only, e.g. a local repo mount).
cd "${DEPLOY_DIR:-/srv/autocommerce}"
SNAP="${1:-latest}"
MIN_TABLES="${DRILL_MIN_TABLES:-100}"
PG_IMAGE="postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73"
RESTIC_IMAGE="restic/restic:0.18.1@sha256:39d9072fb5651c80d75c7a811612eb60b4c06b32ffe87c2e9f3c7222e1797e76"
NAME="ac-restore-drill"
fail() { echo "RESTORE DRILL FAILED: $*" >&2; exit 1; }
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --network none -e POSTGRES_USER=autocommerce \
  -e POSTGRES_DB=autocommerce -e POSTGRES_PASSWORD="$(openssl rand -hex 16)" "$PG_IMAGE" >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT INT TERM
until docker exec "$NAME" pg_isready -U autocommerce -d autocommerce >/dev/null 2>&1; do sleep 1; done
sleep 2
# Fetch first into RAM (/dev/shm) with restic's own exit status checked,
# then copy into the throwaway container and restore.
umask 077
TMPD="$(mktemp -d /dev/shm/ac-drill.XXXXXX)" || fail "cannot create temp dir"
trap 'rm -rf "$TMPD"; docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT INT TERM
docker run --rm -i --env-file ./backup.env ${RESTIC_DOCKER_ARGS:-} -v restic-cache:/root/.cache/restic \
  "$RESTIC_IMAGE" dump "$SNAP" autocommerce.dump > "$TMPD/drill.dump" \
  || fail "restic dump of snapshot $SNAP exited non-zero"
[ -s "$TMPD/drill.dump" ] || fail "snapshot $SNAP is empty"
docker exec -i "$NAME" sh -c 'cat > /tmp/drill.dump' < "$TMPD/drill.dump" \
  || fail "could not copy the dump into the drill container"
rm -f "$TMPD/drill.dump"
docker exec "$NAME" pg_restore -U autocommerce -d autocommerce --no-owner --exit-on-error /tmp/drill.dump \
  || fail "pg_restore exited non-zero"
tables="$(docker exec "$NAME" psql -U autocommerce -d autocommerce -At -c \
  "select count(*) from information_schema.tables where table_schema='public'")"
products="$(docker exec "$NAME" psql -U autocommerce -d autocommerce -At -c "select count(*) from product")"
orders="$(docker exec "$NAME" psql -U autocommerce -d autocommerce -At -c "select count(*) from \"order\"")"
echo "tables=$tables products=$products orders=$orders"
[ "$tables" -ge "$MIN_TABLES" ] || fail "only $tables tables restored (< $MIN_TABLES)"
[ "$products" -ge 1 ] || fail "no products restored"
echo "restore drill ok $(date -u +%Y-%m-%dT%H:%M:%SZ) snapshot=$SNAP"
