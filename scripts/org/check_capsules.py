#!/usr/bin/env python3
"""Fail when a code capsule lists a path that does not exist (B142-04).

    python3 scripts/org/check_capsules.py [--root DIR]

Reads docs/org/capsules/*.md (not README.md). In the sections "Entry points and
key files" and "Test commands" every token that looks like a path (has a "/" or
a known extension) is checked: relative to apps/backend unless it starts with
apps/, scripts/, docs/ or .github/. `a/{b,c}.ts` is expanded and `*` is globbed.
A capsule whose "Last verified" line says unmerged is skipped. Lines marked "(unmerged ...)" are skipped: their files exist only on a branch not merged yet. Standard library only.
"""
from __future__ import annotations

import argparse
import itertools
import re
import sys
from pathlib import Path

ROOT_PREFIXES = ("apps/", "scripts/", "docs/", ".github/")
SECTIONS = ("entry points", "test commands")
EXT = re.compile(r"\.(ts|tsx|js|md|py|sh|json|sql|yml|yaml)$")


def expand(token: str) -> list[str]:
    m = re.search(r"\{([^{}]*)\}", token)
    if not m:
        return [token]
    out: list[str] = []
    for alt in m.group(1).split(","):
        out += expand(token[: m.start()] + alt + token[m.end():])
    return out


def sections(text: str) -> list[str]:
    """Body lines of the wanted '## ' sections."""
    keep, on = [], False
    for line in text.splitlines():
        if line.startswith("## "):
            on = any(line[3:].lower().startswith(s) for s in SECTIONS)
        elif on:
            keep.append(line)
    return keep


def candidates(lines: list[str]) -> list[str]:
    toks: list[str] = []
    for line in lines:
        if "(unmerged" in line.lower():
            continue  # path exists only on an unmerged branch; remove the mark on merge
        if "branch" in line.lower() and "task/" in line:
            continue
        for raw in re.findall(r"[A-Za-z0-9_.@\-/{},*\[\]]+", line.replace("`", " ")):
            t = raw.strip(".,;:")
            if t.startswith(("http", "task/", "claude/", "--")) or t.startswith("/"):
                continue
            if t.startswith("[") or "/" not in t:
                continue
            if any(EXT.search(seg) for seg in t.split("/")[:-1]):
                continue  # "ports.ts/wiring.ts": two names, not one path
            if t.startswith(("src/", "integration-tests/") + ROOT_PREFIXES):
                toks.append(t)
    return toks


def resolve(root: Path, token: str) -> list[Path]:
    base = root if token.startswith(ROOT_PREFIXES) else root / "apps" / "backend"
    out = []
    for t in expand(token):
        if "*" in t:
            hits = list(base.glob(t))
            out.append(hits[0] if hits else base / t)
        else:
            out.append(base / t)
    return out


def check(root: Path) -> list[str]:
    problems: list[str] = []
    for cap in sorted((root / "docs/org/capsules").glob("*.md")):
        if cap.name == "README.md":
            continue
        text = cap.read_text(encoding="utf-8")
        verified = next((l for l in text.splitlines() if l.startswith("Last verified")), "")
        if "unmerged" in verified.lower():
            continue  # whole capsule describes an unmerged branch
        for tok in candidates(sections(text)):
            if tok.startswith(("pnpm", "npx")) or "=" in tok:
                continue
            for p in resolve(root, tok):
                if not p.exists():
                    problems.append(f"{cap.name}: missing path {tok} ({p.relative_to(root)})")
                    break
    return problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    args = ap.parse_args(argv)
    problems = check(Path(args.root))
    for p in problems:
        print(p)
    print(f"capsules: {'FAIL ' + str(len(problems)) if problems else 'ok'}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
