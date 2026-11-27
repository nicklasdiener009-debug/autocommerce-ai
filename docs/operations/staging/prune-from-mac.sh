#!/bin/sh
# Owner-run backup maintenance FROM THE MAC (security review S3-02). The VM's
# key cannot delete backups; this script uses a separate admin key that lives
# only on the owner's Mac (in ./backup-admin.env, chmod 600, same variable
# names as backup.env.example, never copied to the VM).
# Usage: sh prune-from-mac.sh init|prune|snapshots
#   init       create the repository once (before the VM's first backup)
#   prune      monthly: drop stale locks, apply retention, verify
#   snapshots  list snapshots
# Retention keeps every snapshot from the last 35 days, so nothing still
# inside the bucket's 30-day B2 Object Lock retention is ever asked to be
# deleted, plus 8 weekly. On B2 a delete first hides a file; the B2
# lifecycle rule (runbook section 9) removes hidden versions once their
# retention has ended.
set -eu
ENV_FILE="${BACKUP_ADMIN_ENV:-./backup-admin.env}"
RESTIC_IMAGE="restic/restic:0.18.1@sha256:39d9072fb5651c80d75c7a811612eb60b4c06b32ffe87c2e9f3c7222e1797e76"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE" >&2; exit 1; }
restic() { docker run --rm -i --env-file "$ENV_FILE" ${RESTIC_DOCKER_ARGS:-} "$RESTIC_IMAGE" "$@"; }
case "${1:-}" in
  init) restic init ;;
  prune)
    restic unlock
    # --max-unused unlimited: delete only packs that are fully unused (all
    # older than the 30-day lock), never repack partly used young packs.
    # Verify on the first real prune that no lock-denied delete occurs.
    restic forget --tag staging --keep-within 35d --keep-weekly 8 --prune --max-unused unlimited
    restic check --read-data-subset=10%
    ;;
  snapshots) restic snapshots ;;
  *) echo "usage: $0 init|prune|snapshots" >&2; exit 2 ;;
esac
