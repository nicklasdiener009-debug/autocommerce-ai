#!/usr/bin/env python3
"""PR board (B172-02): open PRs, checks, review status by head sha, next action.

Uses only `gh api` REST calls (no GraphQL). Review status comes from REV events
in the ledger (state/ledger.jsonl): a review counts only for the exact head sha
it names; a review of the same brief on another sha is shown as STALE.

    scripts/org/pr-board.sh                  # live, writes state/pr-board.md
    python3 scripts/org/pr_board.py --fixture tests/fixtures/pr_board.json --ledger L.jsonl

Standard library only (scripts/ rule).
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

DEFAULT_LEDGER = "/mnt/project-files/state/ledger.jsonl"
DEFAULT_OUT = "/mnt/project-files/state/pr-board.md"


def gh(path: str) -> object:
    out = subprocess.run(["gh", "api", path], capture_output=True, text=True, check=True).stdout
    return json.loads(out)


def collect(repo: str) -> list[dict]:
    """Live data in the same shape as the fixture."""
    prs = []
    for p in gh(f"repos/{repo}/pulls?state=open&per_page=100"):  # type: ignore[union-attr]
        n = p["number"]
        full = gh(f"repos/{repo}/pulls/{n}")
        sha = p["head"]["sha"]
        runs = gh(f"repos/{repo}/commits/{sha}/check-runs?per_page=100")["check_runs"]  # type: ignore[index]
        prs.append({"pull": full, "check_runs": runs})
    return prs


def read_reviews(path: str) -> list[dict]:
    p = Path(path)
    if not p.exists():
        return []
    out = []
    for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if e.get("ev") == "REV":
            out.append(e)
    return out


def verdict_of(e: dict) -> str:
    v = str(e.get("v", "")).upper()
    if not v:
        return "NONE"
    if "FIX" in v or "CHANGES" in v or "REJECT" in v:
        return "CHANGES"
    return "ACCEPT" if v.startswith("ACCEPT") else v


def review_for(branch: str, head: str, reviews: list[dict]) -> tuple[str, str]:
    """(status, ir) where status is ACCEPT, CHANGES, STALE or NONE."""
    exact = [r for r in reviews if r.get("sha") and head.startswith(str(r["sha"])[:8]) and len(str(r["sha"])) >= 7]
    if exact:
        r = exact[-1]
        return verdict_of(r), str(r.get("ir", ""))
    ids = set(re.findall(r"B\d{3}-\d{2}[a-z]?", branch, flags=re.I))
    same = [r for r in reviews if str(r.get("id", "")).upper() in {i.upper() for i in ids}
            or str(r.get("br", "")) == branch]
    if same:
        return "STALE", str(same[-1].get("ir", ""))
    return "NONE", ""


def checks_of(runs: list[dict]) -> tuple[str, list[str]]:
    red = [r["name"] for r in runs if r.get("conclusion") in ("failure", "timed_out", "cancelled", "action_required")]
    pending = [r for r in runs if r.get("status") != "completed"]
    if red:
        return "red", red
    if pending:
        return "pending", []
    return ("green" if runs else "none"), []


def next_action(row: dict) -> str:
    if row["draft"]:
        return "mark ready"
    if row["mergeable"] == "dirty":
        return "restack"
    if row["checks"] == "red":
        return "fix CI"
    if row["checks"] in ("pending", "none"):
        return "wait for CI"
    if row["review"] in ("NONE", "STALE"):
        return "review"
    if row["review"] == "CHANGES":
        return "fix review findings"
    if row["mergeable"] in ("clean", "unstable", "has_hooks"):
        return "merge (D-019)"
    return "check mergeable state"


def build(data: list[dict], reviews: list[dict]) -> list[dict]:
    rows = []
    for item in data:
        p = item["pull"]
        head = p["head"]["sha"]
        status, failing = checks_of(item.get("check_runs", []))
        review, ir = review_for(p["head"]["ref"], head, reviews)
        row = {
            "number": p["number"],
            "branch": p["head"]["ref"],
            "head": head[:8],
            "draft": bool(p.get("draft")),
            "mergeable": str(p.get("mergeable_state") or "unknown"),
            "checks": status,
            "failing": failing,
            "review": review,
            "ir": ir,
        }
        row["action"] = next_action(row)
        rows.append(row)
    return sorted(rows, key=lambda r: r["number"])


def render(rows: list[dict]) -> str:
    out = ["| PR | branch | head | draft | mergeable | checks | review | next |", "|---|---|---|---|---|---|---|---|"]
    for r in rows:
        chk = r["checks"] + (": " + ", ".join(r["failing"]) if r["failing"] else "")
        rev = r["review"] + (f" (IR-{r['ir']})" if r["ir"] else "")
        out.append(f"| #{r['number']} | {r['branch']} | {r['head']} | {'yes' if r['draft'] else 'no'} | "
                   f"{r['mergeable']} | {chk} | {rev} | {r['action']} |")
    return "\n".join(out) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--repo", default="nicklasdiener009-debug/autocommerce-ai")
    ap.add_argument("--ledger", default=DEFAULT_LEDGER)
    ap.add_argument("--fixture", help="recorded JSON instead of live gh api calls")
    ap.add_argument("--out", help=f"also write the table here (default for the .sh wrapper: {DEFAULT_OUT})")
    a = ap.parse_args(argv)
    try:
        data = json.loads(Path(a.fixture).read_text()) if a.fixture else collect(a.repo)
    except (OSError, ValueError, subprocess.CalledProcessError) as e:
        print(f"cannot read PR data: {type(e).__name__}", file=sys.stderr)
        return 2
    text = render(build(data, read_reviews(a.ledger)))
    sys.stdout.write(text)
    if a.out:
        Path(a.out).write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
