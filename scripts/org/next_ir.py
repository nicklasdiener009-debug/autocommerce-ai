#!/usr/bin/env python3
"""Print the next free IR-W2 review number (B146-06).

IR numbers were used twice (IR-W2-97, and again later) because reviewers picked
"the last one + 1" from memory. This looks at every place a number is used:
review files `IR-W2-<n>[-suffix][b].md` in the reviews folder and `ir` fields
in the ledger (`REV ... ir=<n>`), and prints max + 1.

Usage (stdlib only, Python 3.11+):
  python3 scripts/org/next_ir.py            print the next free number, e.g. 154
  python3 scripts/org/next_ir.py --claim    also create reviews/IR-W2-<n>.md
                                            atomically (O_EXCL) so two reviewers
                                            never get the same number; prints it
Options: --reviews DIR (default /mnt/project-files/reviews),
         --ledger FILE (default /mnt/project-files/state/ledger.jsonl).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

REVIEWS = "/mnt/project-files/reviews"
LEDGER = "/mnt/project-files/state/ledger.jsonl"
FILE_RE = re.compile(r"^IR-W2-(\d+)(?:[a-z])?(?:[-.].*)?$")
IR_RE = re.compile(r"^(?:IR-W2-)?(\d+)[a-z]?$")


def used_numbers(reviews: str, ledger: str) -> set[int]:
    used: set[int] = set()
    if os.path.isdir(reviews):
        for name in os.listdir(reviews):
            m = FILE_RE.match(name)
            if m:
                used.add(int(m.group(1)))
    if os.path.isfile(ledger):
        with open(ledger, encoding="utf-8") as f:
            for line in f:
                try:
                    ir = json.loads(line).get("ir")
                except (ValueError, AttributeError):
                    continue
                m = IR_RE.match(str(ir)) if ir is not None else None
                if m:
                    used.add(int(m.group(1)))
    return used


def next_free(reviews: str, ledger: str) -> int:
    used = used_numbers(reviews, ledger)
    return max(used) + 1 if used else 1


def claim(reviews: str, ledger: str, tries: int = 50) -> int:
    n = next_free(reviews, ledger)
    for _ in range(tries):
        path = os.path.join(reviews, f"IR-W2-{n}.md")
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
        except FileExistsError:
            n += 1
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(f"# IR-W2-{n} (claimed, review in progress)\n")
        return n
    raise SystemExit("next_ir: could not claim a number")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Next free IR-W2 review number")
    p.add_argument("--reviews", default=REVIEWS)
    p.add_argument("--ledger", default=LEDGER)
    p.add_argument("--claim", action="store_true")
    a = p.parse_args(argv)
    if a.claim:
        os.makedirs(a.reviews, exist_ok=True)
        print(claim(a.reviews, a.ledger))
    else:
        print(next_free(a.reviews, a.ledger))
    return 0


if __name__ == "__main__":
    sys.exit(main())
