#!/usr/bin/env python3
"""Print the next free IR-W2 review number (B146-06).

IR numbers were used twice (IR-W2-97, and again later) because reviewers picked
"the last one + 1" from memory. This looks at every place a number is used:
review files `IR-W2-<n>[b][-suffix].md`, ledger `ir` fields (bare numbers,
IR- or IR-W2- prefixed), and REV report filenames in `ref` and `rep`.
It prints max + 1 without opening any referenced reports.

Usage (stdlib only, Python 3.11+):
  python3 scripts/org/next_ir.py            print the next free number, e.g. 154
  python3 scripts/org/next_ir.py --claim    also create reviews/IR-W2-<n>.md
                                            atomically (O_EXCL) so reviewers sharing
                                            one directory get unique numbers
Options: --reviews DIR (default /mnt/project-files/reviews),
         --ledger FILE (default $AC_LEDGER or /mnt/project-files/state/ledger.jsonl).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

REVIEWS = "/mnt/project-files/reviews"
LEDGER = "/mnt/project-files/state/ledger.jsonl"
FILE_RE = re.compile(r"IR-W2-([0-9]+)[a-z]?(?:-.+)?\.md")
IR_RE = re.compile(r"(?:IR-(?:W2-)?)?([0-9]+)[a-z]?")


def used_numbers(reviews: str, ledger: str) -> set[int]:
    used: set[int] = set()

    def remember(match: re.Match[str] | None) -> None:
        if match:
            try:
                used.add(int(match[1]))
            except ValueError:
                # An excessively long decimal field in a malformed ledger row.
                pass

    try:
        names = os.listdir(reviews)
    except FileNotFoundError:
        names = []
    for name in names:
        remember(FILE_RE.fullmatch(name))

    try:
        stream = open(ledger, "rb")
    except FileNotFoundError:
        return used
    with stream:
        for line in stream:
            try:
                row = json.loads(line.decode("utf-8"))
            except (ValueError, RecursionError):
                continue
            if isinstance(row, dict):
                remember(IR_RE.fullmatch(str(row.get("ir"))))
                # A mismatched report still reserves its number. Treat paths
                # as text only, including paths written on another platform.
                if row.get("ev") == "REV":
                    for field in ("ref", "rep"):
                        value = row.get(field)
                        if isinstance(value, str) and value.isprintable():
                            name = value.replace("\\", "/").rsplit("/", 1)[-1]
                            remember(FILE_RE.fullmatch(name))
    return used


def next_free(reviews: str, ledger: str) -> int:
    used = used_numbers(reviews, ledger)
    return max(used) + 1 if used else 1


def claim(reviews: str, ledger: str, tries: int = 50) -> int:
    os.makedirs(reviews, exist_ok=True)
    n = next_free(reviews, ledger)
    for _ in range(tries):
        path = os.path.join(reviews, f"IR-W2-{n}.md")
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
        except FileExistsError:
            n = max(n + 1, next_free(reviews, ledger))
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(f"# IR-W2-{n} (claimed, review in progress)\n")
        return n
    raise SystemExit("next_ir: could not claim a number")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(allow_abbrev=False, description="Next free IR-W2 review number")
    p.add_argument("--reviews", default=REVIEWS)
    p.add_argument("--ledger", default=os.environ.get("AC_LEDGER", LEDGER))
    p.add_argument("--claim", action="store_true")
    a = p.parse_args(argv)
    if a.claim:
        print(claim(a.reviews, a.ledger))
    else:
        print(next_free(a.reviews, a.ledger))
    return 0


if __name__ == "__main__":
    sys.exit(main())
