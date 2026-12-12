#!/bin/sh
# Nightly logical backup of the staging database (PROMPT-003 AG-003-01,
# security review S3-01/S3-02). Pending owner decision P3-04 (provider).
# Run on the VM from the deploy directory by the deploy user, from the
# systemd timer in this folder or by hand.
#
# Order of steps, each one fatal on failure (no snapshot is written unless
# the dump is complete and readable):
#   1. pg_dump into a private directory on /dev/shm (RAM, never on disk),
#      with its own exit status checked (no pipeline hides a failure).
#   2. Reject a dump smaller than BACKUP_MIN_BYTES or with fewer than
#      BACKUP_MIN_TABLES table-data entries (pg_restore --list).
#   3. restic backup (encrypted client-side) from that file, then delete it.
#   4. restic check on a 5 % data sample.
# It also records row counts of key tables (order, product, financial_entry,
# supplier_order, ops_exception), counted right after the dump, in the status
# file, so a restore can be compared with them (backup-restore.md section 4).
# Writes during the dump make them approximate; a failed count is recorded as
# "counts=unavailable" and does not fail the backup.
# The VM never runs forget/prune and never initialises the repository: its
# bucket key should not be able to delete backups. Retention is applied by
# the owner from the Mac (prune-from-mac.sh, runbook section 9).
set -eu
umask 077
# RESTIC_DOCKER_ARGS: optional extra docker run args (tests only, e.g. a local repo mount).
cd "${DEPLOY_DIR:-/srv/autocommerce}"
COMPOSE="docker compose -f docker-compose.staging.yml"
RESTIC_IMAGE="restic/restic:0.18.1@sha256:39d9072fb5651c80d75c7a811612eb60b4c06b32ffe87c2e9f3c7222e1797e76"
MIN_BYTES="${BACKUP_MIN_BYTES:-100000}"
MIN_TABLES="${BACKUP_MIN_TABLES:-100}"
STATUS_FILE="./backup-status"

fail() {
  msg="BACKUP FAILED: $*"
  echo "$msg" >&2
  logger -p user.err -t autocommerce-backup "$msg" 2>/dev/null || true
  printf 'failed %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" > "$STATUS_FILE"
  exit 1
}
restic() {
  docker run --rm -i --network bridge --env-file ./backup.env ${RESTIC_DOCKER_ARGS:-} \
    --security-opt no-new-privileges:true --cap-drop ALL \
    -v restic-cache:/root/.cache/restic "$RESTIC_IMAGE" "$@"
}

[ -d /dev/shm ] || fail "/dev/shm missing"
TMPD="$(mktemp -d /dev/shm/ac-backup.XXXXXX)" || fail "cannot create temp dir"
trap 'rm -rf "$TMPD"' EXIT INT TERM
DUMP="$TMPD/autocommerce.dump"

restic cat config >/dev/null 2>&1 || fail "restic repository unreachable or not initialised (owner initialises it, runbook section 9)"

$COMPOSE exec -T postgres pg_dump -U autocommerce -d autocommerce -Fc > "$DUMP" \
  || fail "pg_dump exited non-zero"
size="$(wc -c < "$DUMP" | tr -d ' ')"
[ "$size" -ge "$MIN_BYTES" ] || fail "dump too small: $size bytes < $MIN_BYTES"
tables="$($COMPOSE exec -T postgres pg_restore --list < "$DUMP" | grep -c 'TABLE DATA')" \
  || fail "dump unreadable by pg_restore --list"
[ "$tables" -ge "$MIN_TABLES" ] || fail "dump has $tables table-data entries < $MIN_TABLES"

COUNT_SQL="select coalesce(string_agg(t || '=' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I', t), false, true, '')))[1]::text, ' ' order by t), 'none') from unnest(array['order','product','financial_entry','supplier_order','ops_exception']) t where to_regclass(quote_ident(t)) is not null"
counts="$($COMPOSE exec -T postgres psql -X -At -U autocommerce -d autocommerce -c "$COUNT_SQL" 2>/dev/null)" \
  && [ -n "$counts" ] || counts="counts=unavailable"

restic backup --stdin --stdin-filename autocommerce.dump --tag staging \
  --host autocommerce-staging < "$DUMP" || fail "restic backup exited non-zero"
rm -f "$DUMP"
restic check --read-data-subset=5% || fail "restic check found errors"

printf 'ok %s bytes=%s tables=%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$size" "$tables" "$counts" > "$STATUS_FILE"
echo "backup ok $(date -u +%Y-%m-%dT%H:%M:%SZ) bytes=$size tables=$tables $counts"
