#!/usr/bin/env python3
"""Print a pull request body for one PR group from the ledger and the review files (B143-03).

Usage (repo root, Python 3.11+ stdlib only):
  python3 scripts/org/pr_body.py GROUP [--login L --name N --thread-url U]
  python3 scripts/org/pr_body.py --list

GROUP is a key of docs/org/pr-groups.json (docs, payments, order-ops, finance,
security, jobs-gdpr, storefront). The two attribution lines come first (copy of
the project PR attribution format); the headings mirror
.github/pull_request_template.md. Inputs: the ledger (LEDGER_FILE, default
/mnt/project-files/state/ledger.jsonl) and PROJECT_FILES (default
/mnt/project-files). Read-only: nothing is posted, pushed or changed.
Attribution values come from the flags or PR_ATTRIB_LOGIN, PR_ATTRIB_NAME and
PR_ATTRIB_THREAD_URL; with none of them the script refuses (use --no-attribution
only for a dry run).
"""
import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GROUPS = ROOT / "docs/org/pr-groups.json"
DEFAULT_LEDGER = "/mnt/project-files/state/ledger.jsonl"


def load_groups(path=GROUPS):
    data = json.loads(Path(path).read_text())
    return {k: v for k, v in data.items() if not k.startswith("_")}


def read_ledger(path):
    """Events as dicts; unreadable lines are skipped, never fatal."""
    out = []
    p = Path(path)
    if not p.is_file():
        return out
    for line in p.read_text().splitlines():
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if isinstance(d, dict) and d.get("id"):
            out.append(d)
    return out


def merge_revs(revs):
    """One entry per review number: repeated or partial REV lines merge, a later field wins; ordered by review number."""
    merged = {}
    for i, r in enumerate(revs):
        key = r.get("ir") or f"n{i}"
        cur = merged.setdefault(key, {})
        cur.update({k: v for k, v in r.items() if v not in (None, "")})
    return sorted(merged.values(), key=lambda r: (num(r.get("ir")), r.get("sha", "")))


def brief_state(events, brief_id):
    """Latest DONE, every REV, latest FAIL of one brief id (ledger order = time order)."""
    mine = [e for e in events if e.get("id") == brief_id]
    done = [e for e in mine if e.get("ev") == "DONE"]
    revs = merge_revs([e for e in mine if e.get("ev") == "REV"])
    fails = [e for e in mine if e.get("ev") == "FAIL"]
    return {
        "id": brief_id,
        "done": done[-1] if done else None,
        "revs": revs,
        "fail": fails[-1] if fails else None,
    }


def num(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def verdict_line(rev):
    ir = rev.get("ir")
    name = f"IR-W2-{ir}" if ir else "review"
    return (
        f"{name} {rev.get('v', '?')} (H{num(rev.get('h'))}/M{num(rev.get('m'))}/L{num(rev.get('l'))}"
        f" at {rev.get('sha', '?')})"
    )


def attribution(login, name, thread_url):
    return [
        f"<!-- claude-projects-attribution: {json.dumps({'github_login': login})} -->",
        f"_Requested by **{name}** · [project thread]({thread_url})_",
    ]


def build(group_id, groups, events, attrib=None):
    if group_id not in groups:
        raise KeyError(group_id)
    g = groups[group_id]
    states = [brief_state(events, b) for b in g["briefs"]]
    lines = list(attrib) if attrib else []
    if lines:
        lines.append("")
    lines += [f"## Summary", f"{g['title']}: {len(states)} briefs batched into one PR (group `{group_id}`).", ""]
    lines += ["## Task / prompt"]
    lines += [", ".join(g["briefs"]), ""]
    lines += ["## Branches and shas", "| Brief | Branch | Head | Gates | Report |", "|---|---|---|---|---|"]
    missing = []
    for s in states:
        d = s["done"]
        if d:
            lines.append(
                f"| {s['id']} | {d.get('br', '?')} | {d.get('sha', '?')} | {d.get('gates', '?')} | {d.get('rep') or d.get('ref') or '?'} |"
            )
        else:
            lines.append(f"| {s['id']} | no DONE in the ledger | | | |")
            missing.append(s["id"])
    lines.append("")
    lines += ["## Review verdicts"]
    open_findings = []
    for s in states:
        if not s["revs"]:
            lines.append(f"- {s['id']}: **no review on file**")
            continue
        for r in s["revs"]:
            lines.append(f"- {s['id']}: {verdict_line(r)}" + (f" [{r['ref']}]" if r.get("ref") else ""))
        last = s["revs"][-1]
        if num(last.get("h")) or num(last.get("m")) or "_WITH" in str(last.get("v", "")).upper():
            open_findings.append(f"{s['id']} H{num(last.get('h'))}/M{num(last.get('m'))} in {verdict_line(last)}")
    lines.append("")
    lines += ["## Evidence"]
    for s in states:
        d = s["done"]
        if d:
            lines.append(f"- {s['id']} @ {d.get('sha', '?')}: gates {d.get('gates', 'not recorded')}")
    lines.append("")
    lines += ["## Risk and rollback"]
    risks = []
    if missing:
        risks.append(f"Briefs without a DONE entry (not ready): {', '.join(missing)}.")
    unreviewed = [s["id"] for s in states if s["done"] and not s["revs"]]
    if unreviewed:
        risks.append(f"Without a review on file: {', '.join(unreviewed)}.")
    failed = [s["id"] for s in states if s["fail"] and not s["done"]]
    if failed:
        risks.append(f"Last event is FAIL: {', '.join(failed)}.")
    risks += [f"Open High/Medium findings: {f}." for f in open_findings]
    lines += [f"- {r}" for r in risks] or ["- No open findings in the ledger."]
    lines.append("- Rollback: revert the merge commit (merge commits only, D-019).")
    lines += ["", "## Conflicts"]
    lines += [f"- {c}" for c in g.get("conflicts", [])] or ["- None recorded."]
    lines += ["", "## Owner approval needed?"]
    todos = g.get("owner_todos", [])
    lines += ["Yes, for the to-dos below; the merge itself follows D-019 (green CI on the exact head, review done)."] if todos else ["No owner decision in this group; the merge follows D-019."]
    lines += [f"- {t}" for t in todos]
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("group", nargs="?")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--login", default=os.environ.get("PR_ATTRIB_LOGIN"))
    ap.add_argument("--name", default=os.environ.get("PR_ATTRIB_NAME"))
    ap.add_argument("--thread-url", default=os.environ.get("PR_ATTRIB_THREAD_URL"))
    ap.add_argument("--no-attribution", action="store_true")
    ap.add_argument("--ledger", default=os.environ.get("LEDGER_FILE", DEFAULT_LEDGER))
    ap.add_argument("--groups", default=str(GROUPS))
    a = ap.parse_args(argv)
    groups = load_groups(a.groups)
    if a.list:
        print("\n".join(sorted(groups)))
        return 0
    if not a.group:
        ap.error("GROUP is required (or --list)")
    if a.group not in groups:
        print(f"unknown group {a.group!r}; known: {', '.join(sorted(groups))}", file=sys.stderr)
        return 2
    attrib = None
    if not a.no_attribution:
        if not (a.login and a.name and a.thread_url):
            print("attribution needs --login, --name and --thread-url (or PR_ATTRIB_*); --no-attribution for a dry run", file=sys.stderr)
            return 2
        attrib = attribution(a.login, a.name, a.thread_url)
    sys.stdout.write(build(a.group, groups, read_ledger(a.ledger), attrib))
    return 0


if __name__ == "__main__":
    sys.exit(main())
