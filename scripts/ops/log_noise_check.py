#!/usr/bin/env python3
"""Log-noise and alert-coverage check (B106-08). Stdlib only.

Scans apps/backend/src (excluding tests) for `formatLog("scope", "event"`
calls and checks (1) every failure event named in
docs/operations/alert-rules.md still exists in the code, and (2) no single
scope emits more than --max-events distinct events (a rough noise signal).

Usage: python3 -I scripts/ops/log_noise_check.py [--root DIR] [--max-events N]
Exit 0 ok, 1 problems found.
"""
import argparse
import re
import sys
from pathlib import Path

CALL = re.compile(r'formatLog\(\s*\n?\s*"([^"]+)"\s*,\s*\n?\s*"([^"]+)"')
DOC_EVENT = re.compile(r"`\[([a-z_-]+)\] ([a-z_.]+)`")


def scan(src: Path) -> tuple[set[tuple[str, str]], str]:
    """Literal formatLog(scope, event) pairs, plus all non-test source text
    (events are often logged through a local wrapper with a variable scope)."""
    found: set[tuple[str, str]] = set()
    texts: list[str] = []
    for p in src.rglob("*.ts"):
        if "__tests__" in p.parts or p.name.endswith(".spec.ts"):
            continue
        t = p.read_text(encoding="utf-8")
        texts.append(t)
        for m in CALL.finditer(t):
            found.add((m.group(1), m.group(2)))
    return found, "\n".join(texts)


def check(root: Path, max_events: int) -> list[str]:
    problems: list[str] = []
    events, text = scan(root / "apps/backend/src")
    doc = (root / "docs/operations/alert-rules.md").read_text(encoding="utf-8")
    for scope, event in sorted(set(DOC_EVENT.findall(doc))):
        if f'"{event}"' not in text:
            problems.append(f"documented event not in code: [{scope}] {event}")
    per_scope: dict[str, int] = {}
    for scope, _ in events:
        per_scope[scope] = per_scope.get(scope, 0) + 1
    for scope, n in sorted(per_scope.items()):
        if n > max_events:
            problems.append(f"scope {scope} has {n} events (> {max_events})")
    return problems


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    ap.add_argument("--max-events", type=int, default=40)
    a = ap.parse_args()
    problems = check(Path(a.root), a.max_events)
    for p in problems:
        print(p)
    print("log noise check:", "FAIL" if problems else "ok")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
