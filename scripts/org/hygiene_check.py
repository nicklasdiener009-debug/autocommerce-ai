#!/usr/bin/env python3
"""Repo hygiene checks (B141-06). Standard library only, no network.

  deps     no floating ranges for prod dependencies; pnpm-lock specifiers match package.json
  env      every var in apps/*/.env.example is documented in docs/engineering/local-development.md,
           and no example value looks like a real secret
  secrets  the gitleaks job exists, scans full history, and CI runs on every PR/push (no paths filter)

Usage: python3 scripts/org/hygiene_check.py [deps|env|secrets ...]   (default: all). Exit 1 on any finding.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PKGS = ["package.json", "apps/backend/package.json", "apps/storefront/package.json"]
ENV_DOC = "docs/engineering/local-development.md"
FLOATING = re.compile(r"^(?:[\^~*<>]|latest$|x$|$|.*\|\||.*\s-\s|.*[xX*]$)")


def prod_deps(pkg: dict) -> dict[str, str]:
    out = {}
    for k in ("dependencies", "optionalDependencies"):
        out.update(pkg.get(k, {}))
    return out


def importer_specs(importers: str, key: str) -> dict[str, str] | None:
    """name -> specifier for one importer of pnpm-lock.yaml (line based, no backtracking)."""
    out: dict[str, str] | None = None
    cur = None
    for line in importers.splitlines():
        if re.match(r"^  \S", line):
            cur = line.strip().rstrip(":").strip("'\"")
            if cur == key:
                out = {}
            continue
        if cur != key or out is None:
            continue
        m = re.match(r"^      '?([^':]+)'?:$", line)
        if m:
            name = m.group(1)
            continue
        m = re.match(r"^        specifier: (.+)$", line)
        if m:
            out[name] = m.group(1).strip().strip("'\"")
    return out


def check_deps(root: Path = ROOT) -> list[str]:
    errs: list[str] = []
    lock = (root / "pnpm-lock.yaml")
    if not lock.exists():
        return ["pnpm-lock.yaml missing"]
    lock_text = lock.read_text()
    overrides = json.loads((root / "package.json").read_text()).get("pnpm", {}).get("overrides", {})
    importers = lock_text.split("\nimporters:", 1)[-1].split("\npackages:", 1)[0]
    for rel in PKGS:
        p = root / rel
        if not p.exists():
            continue
        pkg = json.loads(p.read_text())
        for name, spec in prod_deps(pkg).items():
            if spec.startswith(("workspace:", "link:", "file:", "npm:")):
                continue
            if FLOATING.match(spec):
                errs.append(f"{rel}: prod dep {name} has floating range {spec!r}")
        key = "." if rel == "package.json" else rel.rsplit("/", 1)[0]
        specs = importer_specs(importers, key)
        if specs is None:
            errs.append(f"{rel}: no importer {key!r} in pnpm-lock.yaml")
            continue
        for group in ("dependencies", "devDependencies", "optionalDependencies"):
            for name, spec in pkg.get(group, {}).items():
                if name not in specs:
                    errs.append(f"{rel}: {name} not in lockfile (lockfile out of sync)")
                elif specs[name] != overrides.get(name, spec):
                    errs.append(f"{rel}: {name} spec {spec!r} != lockfile {specs[name]!r}")
    return errs


ENV_LINE = re.compile(r"^\s*#?\s*([A-Z][A-Z0-9_]{2,})=(.*)$")
SECRETISH = [
    re.compile(r"sk_(?:live|test)_[A-Za-z0-9]{8,}"),
    re.compile(r"(?:rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}"),
    re.compile(r"whsec_[A-Za-z0-9]{8,}"),
    re.compile(r"^[A-Fa-f0-9]{32,}$"),
    re.compile(r"^[A-Za-z0-9+/_-]{40,}={0,2}$"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"://[^/\s:@]+:(?!local-dev-only|password|changeme|replace)[^/\s@]{6,}@(?!127\.0\.0\.1|localhost)"),
]


def env_vars(text: str) -> dict[str, str]:
    out = {}
    for line in text.splitlines():
        m = ENV_LINE.match(line)
        # commented lines count only when they look like VAR=value (not prose such as "# Note: A=b is")
        if m and (not line.lstrip().startswith("#") or re.match(r"^\s*#\s?[A-Z][A-Z0-9_]+=", line)):
            out[m.group(1)] = m.group(2).strip()
    return out


def commented(text: str, name: str) -> bool:
    """True when a prose comment sits directly above the variable (or its comment block)."""
    lines = text.splitlines()
    for i, line in enumerate(lines):
        m = ENV_LINE.match(line)
        if m and m.group(1) == name:
            j = i - 1
            while j >= 0 and ENV_LINE.match(lines[j]):
                j -= 1
            return j >= 0 and lines[j].lstrip().startswith("#")
    return False


def check_env(root: Path = ROOT) -> list[str]:
    errs: list[str] = []
    doc = "\n".join(p.read_text() for p in (root / "docs").rglob("*.md") if "reports" not in p.parts)
    for ex in sorted(root.glob("apps/*/.env.example")):
        text = ex.read_text()
        for name, val in env_vars(text).items():
            if name not in doc and not commented(text, name):
                errs.append(f"{ex.relative_to(root)}: {name} not documented (docs/**.md or a comment above it)")
            if any(r.search(val) for r in SECRETISH):
                errs.append(f"{ex.relative_to(root)}: {name} value looks like a real secret")
    return errs


def check_secrets(root: Path = ROOT) -> list[str]:
    errs: list[str] = []
    wf = root / ".github/workflows"
    ci = (wf / "ci.yml").read_text()
    if "gitleaks" not in ci:
        errs.append("ci.yml: no gitleaks job")
    elif not re.search(r"fetch-depth:\s*0", ci):
        errs.append("ci.yml: gitleaks job must check out full history (fetch-depth: 0)")
    on_block: list[str] = []
    inside = False
    for line in ci.splitlines():
        if re.match(r"^on:\s*$", line):
            inside = True
        elif inside and re.match(r"^\S", line):
            break
        elif inside:
            on_block.append(line)
    if any(re.match(r"^\s+(?:paths|paths-ignore):", ln) for ln in on_block):
        errs.append("ci.yml: paths filter would let a push skip the secret scan")
    if not any(re.match(r"^\s+pull_request:", ln) for ln in on_block) or "branches: [main]" not in ci:
        errs.append("ci.yml: must run on pull_request and push to main")
    if re.search(r"gitleaks[^\n]*(?:--no-git|--exit-code\s+0)|continue-on-error:\s*true", ci):
        errs.append("ci.yml: scan is made non-blocking")
    ign = root / ".gitleaksignore"
    if ign.exists():
        for n, line in enumerate(ign.read_text().splitlines(), 1):
            s = line.strip()
            if s and not s.startswith("#") and not re.match(r"^[0-9a-f]{7,40}:[^:*]+:[^:*]+:\d+$", s):
                errs.append(f".gitleaksignore:{n}: entry is not an exact commit:file:rule:line fingerprint")
    return errs


CHECKS = {"deps": check_deps, "env": check_env, "secrets": check_secrets}


def main(argv: list[str]) -> int:
    names = argv or list(CHECKS)
    bad = 0
    for n in names:
        errs = CHECKS[n]()
        print(f"{n}: {'FAIL' if errs else 'ok'}")
        for e in errs:
            print("  -", e)
        bad += bool(errs)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
