#!/usr/bin/env bash
# own-diff-equal.sh <old_head> <new_head> <main>
# D-019 helper: is the branch's OWN net change (merge-base(head, main)..head) the same for both heads?
# Prints overall and per-file patch-ids, differing files, and merge commits' conflict hunks (git show --cc).
# Exit 0 = IDENTICAL, 1 = DIFFERENT, 2 = usage/error. Needs both heads and main fetched with enough history.
set -u
[ $# -eq 3 ] || { echo "usage: $0 <old_head> <new_head> <main>" >&2; exit 2; }
old=$1; new=$2; main=$3
for r in "$old" "$new" "$main"; do git rev-parse -q --verify "$r^{commit}" >/dev/null || { echo "unknown rev $r" >&2; exit 2; }; done
bo=$(git merge-base "$old" "$main") || { echo "no merge-base old/main" >&2; exit 2; }
bn=$(git merge-base "$new" "$main") || { echo "no merge-base new/main" >&2; exit 2; }
pid() { git diff --binary "$1..$2" -- "${@:3}" | git patch-id --stable | cut -d' ' -f1; }
echo "old=$old base=$bo"; echo "new=$new base=$bn"
po=$(pid "$bo" "$old"); pn=$(pid "$bn" "$new")
echo "patch-id old=${po:-empty} new=${pn:-empty}"
diffs=0
files=$( { git diff --name-only "$bo..$old"; git diff --name-only "$bn..$new"; } | sort -u)
for f in $files; do
  a=$(pid "$bo" "$old" "$f"); b=$(pid "$bn" "$new" "$f")
  if [ "$a" != "$b" ]; then echo "DIFF file=$f old=${a:-none} new=${b:-none}"; diffs=$((diffs+1)); fi
done
echo "--- final-state check: files the old head changed whose blob differs in the new head"
echo "(a patch-id DIFF with none here only means main moved; blob-differs files with new==main landed on main, review the rest)"
for f in $(git diff --name-only "$bo..$old"); do
  a=$(git rev-parse -q "$old:$f" 2>/dev/null); b=$(git rev-parse -q "$new:$f" 2>/dev/null); m=$(git rev-parse -q "$main:$f" 2>/dev/null)
  if [ "$a" != "$b" ]; then
    if [ "$b" = "$m" ]; then echo "blob-differs file=$f new==main"; else echo "blob-differs file=$f new!=main"; fi
  fi
done
echo "--- merge commits in $old..$new (conflict-resolution hunks via git show --cc)"
for m in $(git rev-list --merges "$old..$new"); do
  n=$(git show --cc --format= "$m" | grep -c '^@@@')
  echo "merge $m cc-hunks=$n"
  [ "$n" -gt 0 ] && git show --cc --format= "$m" | grep -E '^(diff --cc|@@@)'
done
if [ "$po" = "$pn" ] && [ "$diffs" -eq 0 ]; then echo "VERDICT IDENTICAL"; exit 0; fi
echo "VERDICT DIFFERENT ($diffs files differ by patch-id)"; exit 1
