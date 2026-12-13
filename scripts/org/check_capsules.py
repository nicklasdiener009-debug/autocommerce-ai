#!/usr/bin/env python3
"""Verify docs/org/capsules/*.md: <=60 lines, front matter, Last verified sha, referenced paths exist.

Usage: python3 scripts/org/check_capsules.py [--sha SHA --bump]   (stdlib only, repo root)
--bump rewrites every 'Last verified: <sha>' to SHA. Exit 1 on any problem.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CAP = ROOT / "docs/org/capsules"
BE = ROOT / "apps/backend"
PATH_RE = re.compile(r"`?((?:apps/|src/|integration-tests/|scripts/|docs/)[\w./@{},*\-\[\]]+)")


def candidates(ref):
    ref = ref.rstrip(".,;:)`")
    ref = re.sub(r":\d+(@\w+)?$", "", ref)
    outs = [ref]
    m = re.search(r"\{([^}]*)\}", ref)
    if m:
        outs = [ref[:m.start()] + alt + ref[m.end():] for alt in m.group(1).split(",")]
    return outs


def exists(p):
    if "*" in p:
        return bool(list(ROOT.glob(p)) or list(BE.glob(p)))
    return (ROOT / p).exists() or (BE / p).exists()


def main():
    args = sys.argv[1:]
    sha = args[args.index("--sha") + 1] if "--sha" in args else None
    bad = []
    for f in sorted(CAP.glob("*.md")):
        if f.name == "README.md":
            continue
        txt = f.read_text()
        n = len(txt.splitlines())
        if n > 60:
            bad.append(f"{f.name}: {n} lines > 60")
        if not txt.startswith("---\nname:"):
            bad.append(f"{f.name}: missing front matter")
        if not re.search(r"^Last verified: [0-9a-f]{7,40}", txt, re.M):
            bad.append(f"{f.name}: no Last verified sha")
        if sha and "--bump" in args:
            txt = re.sub(r"^Last verified: [0-9a-f]{7,40}", f"Last verified: {sha}", txt, flags=re.M)
            f.write_text(txt)
        for line in txt.splitlines():
            for m in PATH_RE.finditer(line):
                for c in candidates(m.group(1)):
                    if not exists(c):
                        bad.append(f"{f.name}: missing path {c}")
    print("\n".join(sorted(set(bad))) or "capsules ok")
    return 1 if bad else 0


sys.exit(main())
