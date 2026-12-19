#!/usr/bin/env python3
"""Env-var contract (B133-05a): every env var read in app source must appear in
docs/operations/env-reference.md. Usage: env_reference.py [--list-missing]"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
DOC = ROOT / "docs/operations/env-reference.md"
SCAN = [ROOT / "apps/backend/src", ROOT / "apps/backend/medusa-config.ts", ROOT / "apps/storefront/app", ROOT / "apps/storefront/lib", ROOT / "apps/storefront/proxy.ts", ROOT / "apps/storefront/next.config.ts"]
PAT = re.compile(r"\b(?:process\.)?env(?:\.([A-Z][A-Z0-9_]{2,})|\[\s*[\"']([A-Z][A-Z0-9_]{2,})[\"']\s*\])")
SKIP = ("__tests__", "/migrations/", ".spec.", ".test.")


def files(p):
    if p.is_file():
        yield p
    elif p.exists():
        for f in sorted(p.rglob("*")):
            if f.suffix in (".ts", ".tsx", ".js", ".mjs") and not any(s in str(f) for s in SKIP):
                yield f


def used():
    """name -> first file (relative) that reads it."""
    out = {}
    for base in SCAN:
        for f in files(base):
            for m in PAT.finditer(f.read_text(encoding="utf-8", errors="ignore")):
                out.setdefault(m.group(1) or m.group(2), str(f.relative_to(ROOT)))
    return out


def documented():
    if not DOC.exists():
        return set()
    return set(re.findall(r"`([A-Z][A-Z0-9_]{2,})`", DOC.read_text(encoding="utf-8")))


def missing():
    u, d = used(), documented()
    return sorted((n, u[n]) for n in u if n not in d)


if __name__ == "__main__":
    m = missing()
    for n, f in m:
        print(f"{n}\t{f}")
    sys.exit(1 if m and "--list-missing" not in sys.argv else 0)
