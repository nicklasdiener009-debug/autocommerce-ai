#!/usr/bin/env python3
"""Fail if a detection signal named in docs/operations/game-day.md is not in the code.

A signal is a backticked token in the "Detection signal" column of a scenario
row. It must appear as a string in apps/backend/src (non-test files) or in
docs/operations/staging (units, scripts). Scenarios with no signal in code say
"GAP:" in that column and carry no backticks. Stdlib only.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DOC = ROOT / "docs/operations/game-day.md"
SEARCH = [ROOT / "apps/backend/src", ROOT / "docs/operations/staging"]


def corpus(roots):
    parts = []
    for base in roots:
        for p in base.rglob("*"):
            if p.is_file() and "__tests__" not in p.parts and p.suffix in {
                ".ts", ".sh", ".service", ".timer", ".example", ".env", ".js",
            }:
                parts.append(p.read_text(errors="ignore"))
    return "\n".join(parts)


def scenarios(text):
    rows = []
    for line in text.splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if line.startswith("|") and len(cells) >= 6 and re.match(r"^\d+$", cells[0]):
            rows.append(cells)
    return rows


def check(text, code):
    errors = []
    rows = scenarios(text)
    if len(rows) != 12:
        errors.append(f"expected 12 scenarios, found {len(rows)}")
    for cells in rows:
        num, name, signal, first, role, runbook = cells[:6]
        tokens = re.findall(r"`([^`]+)`", signal)
        if not tokens and "GAP:" not in signal:
            errors.append(f"scenario {num} {name}: no signal and no GAP")
        for t in tokens:
            if t not in code:
                errors.append(f"scenario {num} {name}: signal not in code: {t}")
        if not first or not role:
            errors.append(f"scenario {num} {name}: first action or role empty")
        link = re.search(r"\]\(([^)]+)\)", runbook)
        if not link:
            errors.append(f"scenario {num} {name}: no runbook link")
        elif not (DOC.parent / link.group(1).split("#")[0]).exists():
            errors.append(f"scenario {num} {name}: runbook missing: {link.group(1)}")
    return errors


def main():
    errors = check(DOC.read_text(), corpus(SEARCH))
    for e in errors:
        print("FAIL", e)
    print("game-day check:", "FAILED" if errors else "ok")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
