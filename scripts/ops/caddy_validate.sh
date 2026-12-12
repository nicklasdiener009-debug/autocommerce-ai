#!/usr/bin/env bash
# Validate Caddyfile(s) with the official caddy image (free). CI-ready:
# exit 0 = valid, non-zero = invalid or docker missing.
# Usage: scripts/ops/caddy_validate.sh [Caddyfile ...]   (default: Caddyfile.staging)
set -euo pipefail
cd "$(dirname "$0")/../.."
IMAGE="${CADDY_IMAGE:-caddy:2}"
files=("$@")
[ ${#files[@]} -gt 0 ] || files=(Caddyfile.staging)
command -v docker >/dev/null || { echo "docker not found" >&2; exit 2; }
for f in "${files[@]}"; do
  [ -f "$f" ] || { echo "missing: $f" >&2; exit 2; }
  echo "caddy validate $f"
  docker run --rm -v "$PWD/$f:/etc/caddy/Caddyfile:ro" "$IMAGE" \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
done
