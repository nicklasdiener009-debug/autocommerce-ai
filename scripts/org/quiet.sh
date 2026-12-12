#!/usr/bin/env bash
# quiet.sh <cmd...> : run a noisy command, keep the full log in a file, print a short summary.
# Usage: scripts/org/quiet.sh pnpm --filter backend test:unit
# Env: AC_QUIET_DIR (log dir, default /tmp/ac-quiet), AC_QUIET_MAX (max failure items, default 15).
# Exit code is the command's own exit code. Summary logic: scripts/org/quiet_summary.py.
set -u
if [ $# -eq 0 ]; then echo "usage: quiet.sh <cmd...>" >&2; exit 2; fi
dir="${AC_QUIET_DIR:-/tmp/ac-quiet}"
mkdir -p "$dir"
log="$(mktemp "$dir/run-XXXXXX.log")"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
start=$(date +%s)
find "$dir" -name "run-*.log" -mtime +1 -delete 2>/dev/null
"$@" >"$log" 2>&1 </dev/null
code=$?
secs=$(( $(date +%s) - start ))
python3 -I "$here/quiet_summary.py" "$log" "$code" "$secs" "$*"
exit "$code"
