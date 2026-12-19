#!/usr/bin/env bash
# Docs checks for a docs PR: links (check_docs.py), capsule size and index coverage.
# Usage: bash scripts/org/docs_check.sh   (exit 0 = ok, 1 = problems printed)
set -u
cd "$(dirname "$0")/../.."
fail=0
python3 scripts/check_docs.py --only-existing || fail=1
for f in docs/org/capsules/*.md; do
  b=$(basename "$f")
  [ "$b" = README.md ] && continue
  n=$(wc -l <"$f")
  [ "$n" -le 60 ] || { echo "$f: $n lines (max 60)"; fail=1; }
  grep -q "($b)" docs/org/capsules/README.md || { echo "$f: not listed in capsules/README.md"; fail=1; }
done
for f in docs/operations/*.md; do
  b=$(basename "$f")
  [ "$b" = README.md ] && continue
  grep -q "($b)" docs/operations/README.md || { echo "$f: not listed in docs/operations/README.md"; fail=1; }
done
[ "$fail" -eq 0 ] && echo "docs_check: ok"
exit "$fail"
