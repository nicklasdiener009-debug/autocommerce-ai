#!/usr/bin/env bash
# One-call status for a lead, read from the ledger (never the whole file in chat).
# Prints: last 30 events, DONE shas with no later REV for the same sha, open Q lines,
# DEC of the last 24 h, and open PRs (scripts/org/pr-board.sh if present, else gh api).
# Usage: bash scripts/org/lead-status.sh [--no-prs]     Env: AC_LEDGER, AC_REPO (owner/repo)
set -u
L=${AC_LEDGER:-/mnt/project-files/state/ledger.jsonl}
REPO=${AC_REPO:-nicklasdiener009-debug/autocommerce-ai}
[ -r "$L" ] || { echo "ledger not readable: $L"; exit 1; }
python3 -I - "$L" <<'PY'
import sys, json, datetime
rows = []
for ln in open(sys.argv[1], encoding="utf-8"):
    try:
        rows.append(json.loads(ln))
    except ValueError:
        pass
def fmt(o, keys=("sha", "br", "gates", "v", "h", "m", "pick", "why", "need", "ready", "ir", "rep", "ref", "to")):
    extra = " ".join(f"{k}={str(o[k])[:90]}" for k in keys if k in o)
    return f"{o.get('t','?')} {o.get('ev','?'):6} {o.get('id','?')} {extra}".rstrip()
print("== last 30 events")
for o in rows[-30:]:
    print(fmt(o))
sh = lambda s: (s or "")[:8]
reviewed = {sh(o.get("sha")) for o in rows if o.get("ev") == "REV" and o.get("sha")}
# a REV can also name the reviewed sha in base=
reviewed |= {sh(o.get("base")) for o in rows if o.get("ev") == "REV" and o.get("base")}
print("\n== unreviewed DONE shas (no REV for the same sha; latest sha per id)")
latest = {}
for o in rows:
    if o.get("ev") == "DONE" and o.get("sha"):
        latest[o["id"]] = o
unrev = [o for o in latest.values() if sh(o["sha"]) not in reviewed]
for o in unrev[-25:]:
    print(fmt(o, ("sha", "br", "gates")))
print(f"({len(unrev)} of {len(latest)} DONE briefs unreviewed, newest 25 shown; sonnet briefs outside money/security/data/concurrency need no independent review, check the model tag)")
print("\n== open Q (latest Q per id, no later DONE or ASSIGN for that id)")
lastq = {}
for i, o in enumerate(rows):
    if o.get("ev") == "Q":
        lastq[o["id"]] = i
for id_, i in lastq.items():
    if not any(o.get("id") == id_ and o.get("ev") in ("DONE", "ASSIGN") for o in rows[i + 1:]):
        print(fmt(rows[i], ("ready", "hold", "file", "why", "need")))
print("\n== DEC of the last 24 h")
now = datetime.datetime.now(datetime.timezone.utc)
for o in rows:
    if o.get("ev") != "DEC":
        continue
    try:
        t = datetime.datetime.strptime(o["t"], "%Y-%m-%dT%H:%MZ").replace(tzinfo=datetime.timezone.utc)
    except (KeyError, ValueError):
        continue
    if now - t <= datetime.timedelta(hours=24):
        print(fmt(o, ("pick", "why", "note", "ref", "sha")))
PY
echo
echo "== open PRs"
if [ "${1:-}" = "--no-prs" ]; then echo "(skipped)"
elif [ -x scripts/org/pr-board.sh ] || [ -f scripts/org/pr-board.sh ]; then bash scripts/org/pr-board.sh
else
  gh api "repos/$REPO/pulls?state=open&per_page=100" --jq '.[]|"#\(.number) \(.head.ref) \(.head.sha[:8]) draft=\(.draft) \(.title[:70])"' 2>&1 | head -60 \
    || echo "gh unavailable; see /mnt/project-files/state/pr-board.md"
fi
