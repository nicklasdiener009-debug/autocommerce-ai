#!/bin/sh
# Nightly logical backup of the staging database (PROMPT-003 AG-003-01).
# Pending owner decision P3-04 (provider). Run on the VM from the deploy
# directory (the one holding docker-compose.staging.yml), by the deploy user,
# from the systemd timer in this folder or by hand.
# pg_dump streams straight into restic (encrypted client-side, deduplicated),
# so no unencrypted dump is written to disk. Retention: 14 daily, 8 weekly.
set -eu
# RESTIC_DOCKER_ARGS: optional extra docker run args (tests only, e.g. a local repo mount).
cd "${DEPLOY_DIR:-/srv/autocommerce}"
COMPOSE="docker compose -f docker-compose.staging.yml"
RESTIC_IMAGE="restic/restic:0.18.1@sha256:39d9072fb5651c80d75c7a811612eb60b4c06b32ffe87c2e9f3c7222e1797e76"
restic() {
  docker run --rm -i --network bridge --env-file ./backup.env ${RESTIC_DOCKER_ARGS:-} \
    --security-opt no-new-privileges:true --cap-drop ALL \
    -v restic-cache:/root/.cache/restic "$RESTIC_IMAGE" "$@"
}
# First run only: create the repository (fails harmlessly if it exists).
restic cat config >/dev/null 2>&1 || restic init
$COMPOSE exec -T postgres pg_dump -U autocommerce -d autocommerce -Fc \
  | restic backup --stdin --stdin-filename autocommerce.dump --tag staging --host autocommerce-staging
restic forget --tag staging --keep-daily 14 --keep-weekly 8 --prune
restic check --read-data-subset=5%
echo "backup ok $(date -u +%Y-%m-%dT%H:%M:%SZ)"
