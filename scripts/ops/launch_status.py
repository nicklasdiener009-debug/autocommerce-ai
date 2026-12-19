#!/usr/bin/env python3
"""Static launch status page (B162-08). Python 3.11+ stdlib only.

    python3 scripts/ops/launch_status.py --prs prs.json [--ledger ledger.jsonl] [--out docs/operations/launch-status.html]

Inputs, all local files, nothing is fetched and the page loads nothing external:
  docs/operations/go-no-go.md  verdict, owner decisions, launch env tables
  --prs      JSON list [{number,title,head,branch,draft}], e.g.
             gh api "repos/OWNER/REPO/pulls?state=open&per_page=100" --jq '[.[]|{number,title,head:.head.sha[0:8],branch:.head.ref,draft}]'
  --ledger   agent ledger (default /mnt/project-files/state/ledger.jsonl); open
             reviews and fix rounds come from `scripts/org/ledger.py status --open`.
Every value is HTML-escaped. The verdict is copied from go-no-go.md, never decided here.
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
E = html.escape


def md_section(text: str, heading: str) -> list[str]:
    out, on = [], False
    for line in text.splitlines():
        if line.startswith("## "):
            on = line[3:].strip().lower().startswith(heading.lower())
            continue
        if on:
            out.append(line)
    return out


def md_table(lines: list[str]) -> list[list[str]]:
    rows = []
    for line in lines:
        if line.startswith("|") and not re.match(r"^\|[\s:|-]+\|?$", line):
            rows.append([c.strip() for c in line.strip().strip("|").split("|")])
    return rows[1:] if rows else []  # drop header row


def table(head: list[str], rows: list[list[str]], empty: str) -> str:
    if not rows:
        return f"<p><em>{E(empty)}</em></p>"
    th = "".join(f"<th>{E(h)}</th>" for h in head)
    body = "".join("<tr>" + "".join(f"<td>{E(c)}</td>" for c in r) + "</tr>" for r in rows)
    return f"<table><tr>{th}</tr>{body}</table>"


def ledger_open(ledger: Path) -> list[list[str]]:
    unreadable = [["ledger", "UNREADABLE", "", "", "ledger unreadable: status of open work unknown"]]
    if not ledger.is_file():
        return unreadable
    r = subprocess.run([sys.executable, str(ROOT / "scripts/org/ledger.py"), "status", "--open", "--file", str(ledger)], capture_output=True, text=True)
    if r.returncode != 0:
        return unreadable
    rows = []
    for line in r.stdout.splitlines()[1:]:
        if line.startswith("FAIL=") or not line.strip():
            continue
        rows.append(line.split(None, 4) if line.strip() else [])
    return [(x + [""] * 5)[:5] for x in rows]


def render(gng: str, prs: list[dict], open_rows: list[list[str]], now: str) -> str:
    verdict = next((l.lstrip("# ").strip() for l in gng.splitlines() if l.startswith("## Verdict")), "Verdict missing")
    verdict_class = "go" if verdict.upper().split(":", 1)[-1].strip().startswith("GO") and "NO-GO" not in verdict.upper() else "nogo"
    decisions = md_table(md_section(gng, "Owner decisions"))
    env = md_table(md_section(gng, "Launch env"))
    pr_rows = [[f"#{p.get('number')}", str(p.get("title", "")), str(p.get("branch", "")), str(p.get("head", "")), "draft" if p.get("draft") else "ready"] for p in prs]
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AutoCommerce launch status</title>
<style>body{{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color:#1a1a1a}}
table{{border-collapse:collapse;width:100%;margin:.5rem 0 1.5rem}}th,td{{border:1px solid #bbb;padding:.35rem .5rem;text-align:left;vertical-align:top}}
th{{background:#f0f0f0}}.v{{padding:.6rem 1rem;border-radius:.4rem;font-weight:700}}.nogo{{background:#fde2e2;color:#7a1010}}.go{{background:#dff5e1;color:#14521c}}</style></head><body>
<h1>Launch status</h1>
<p>Generated {E(now)} from <code>docs/operations/go-no-go.md</code>, the open PR list and the agent ledger. Static page, no scripts, no external requests. The verdict is copied from the go/no-go document; it is not a decision.</p>
<p class="v {verdict_class}">{E(verdict)}</p>
<h2>Owner decisions open</h2>
{table(["Item", "Source", "Needed before"], decisions, "none listed")}
<h2>Launch environment to-do (names only)</h2>
{table(["Variable", "Purpose", "Where"], env, "none listed")}
<h2>Open pull requests ({len(pr_rows)})</h2>
{table(["PR", "Title", "Branch", "Head", "State"], pr_rows, "no open pull requests")}
<h2>Open reviews and failures ({len(open_rows)})</h2>
{table(["Brief", "State", "Done sha", "Review", "Fail"], open_rows, "nothing open")}
</body></html>
"""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--prs", required=True)
    ap.add_argument("--ledger", default="/mnt/project-files/state/ledger.jsonl")
    ap.add_argument("--gng", default=str(ROOT / "docs/operations/go-no-go.md"))
    ap.add_argument("--out", default=str(ROOT / "docs/operations/launch-status.html"))
    ap.add_argument("--now", default=dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%MZ"))
    a = ap.parse_args()
    page = render(Path(a.gng).read_text(encoding="utf-8"), json.loads(Path(a.prs).read_text(encoding="utf-8")), ledger_open(Path(a.ledger)), a.now)
    Path(a.out).write_text(page, encoding="utf-8")
    print(f"wrote {a.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
