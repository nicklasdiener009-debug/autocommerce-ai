#!/usr/bin/env python3
"""CI-free lockfile and Medusa pin check (B168-06). Stdlib only, no network.

Checks, from files in the repository:
  1. every importer in pnpm-lock.yaml matches its package.json (same names and specifiers);
  2. all direct @medusajs/* dependencies of apps/backend are exact versions (no ^ ~ ranges)
     and the Medusa framework family shares one version (@medusajs/ui is versioned separately);
  3. no Enterprise Edition package (D-017) is a direct dependency, a lockfile importer entry
     or referenced in apps/backend/medusa-config.ts. They stay installed transitively but dormant;
  4. package.json packageManager is pnpm and the lockfileVersion is the one this script knows.

Usage: python3 -I scripts/ops/lockfile_drift.py [--root DIR]
Exit 0 = no drift, 1 = drift (one line per finding), 2 = usage or file error.
It does not verify package integrity hashes; `pnpm install --frozen-lockfile` does that.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

EE_PACKAGES = ("@medusajs/rbac", "@medusajs/audit", "@medusajs/auth-oidc")
SEPARATE_VERSIONING = ("@medusajs/ui", "@medusajs/icons", "@medusajs/ui-preset")
KNOWN_LOCKFILE_VERSIONS = ("9.0",)
DEP_SECTIONS = ("dependencies", "devDependencies", "optionalDependencies")


def parse_importers(lock_text: str) -> dict[str, dict[str, str]]:
    """importer path -> {package name: specifier}. Minimal reader for lockfile v9."""
    out: dict[str, dict[str, str]] = {}
    in_importers = False
    importer = None
    name = None
    for line in lock_text.splitlines():
        if line.startswith("importers:"):
            in_importers = True
            continue
        if in_importers and line and not line.startswith(" "):
            break
        if not in_importers:
            continue
        m = re.match(r"^  (\S.*):\s*$", line)
        if m:
            importer = m.group(1).strip("'\"")
            out[importer] = {}
            continue
        m = re.match(r"^      ('?)([^\s'][^:]*?)\1:\s*$", line)
        if m and importer is not None:
            name = m.group(2)
            continue
        m = re.match(r"^        specifier:\s*(.+?)\s*$", line)
        if m and importer is not None and name is not None:
            out[importer][name] = m.group(1).strip("'\"")
    return out


def parse_overrides(lock_text: str) -> dict[str, str]:
    """Top-level `overrides:` block: pnpm rewrites those specifiers in importers."""
    out: dict[str, str] = {}
    on = False
    for line in lock_text.splitlines():
        if line.startswith("overrides:"):
            on = True
            continue
        if on and line and not line.startswith(" "):
            break
        m = re.match(r"^  ('?)([^'\s][^']*?)\1:\s*(.+?)\s*$", line) if on else None
        if m:
            out[m.group(2)] = m.group(3).strip("'\"")
    return out


def package_deps(pkg: dict) -> dict[str, str]:
    deps: dict[str, str] = {}
    for sec in DEP_SECTIONS:
        deps.update(pkg.get(sec, {}) or {})
    return deps


def check(root: Path) -> list[str]:
    findings: list[str] = []
    lock_path = root / "pnpm-lock.yaml"
    lock_text = lock_path.read_text(encoding="utf-8")
    m = re.match(r"lockfileVersion:\s*'?([0-9.]+)'?", lock_text)
    if not m or m.group(1) not in KNOWN_LOCKFILE_VERSIONS:
        findings.append(f"lockfileVersion {m.group(1) if m else '?'} is not one of {KNOWN_LOCKFILE_VERSIONS}")
    root_pkg = json.loads((root / "package.json").read_text(encoding="utf-8"))
    if not str(root_pkg.get("packageManager", "")).startswith("pnpm@"):
        findings.append("package.json packageManager is not pnpm@<version>")

    importers = parse_importers(lock_text)
    overrides = parse_overrides(lock_text)
    for path, locked in importers.items():
        pj = root / path / "package.json" if path != "." else root / "package.json"
        if not pj.exists():
            findings.append(f"importer {path}: no package.json")
            continue
        declared = package_deps(json.loads(pj.read_text(encoding="utf-8")))
        for dep in sorted(set(declared) | set(locked)):
            if dep in overrides and locked.get(dep) == overrides[dep]:
                continue  # pnpm.overrides in package.json rewrote the specifier
            if declared.get(dep) != locked.get(dep):
                findings.append(f"importer {path}: {dep} package.json={declared.get(dep)} lockfile={locked.get(dep)}")
        for ee in EE_PACKAGES:
            if ee in declared or ee in locked:
                findings.append(f"importer {path}: Enterprise package {ee} is a direct dependency (D-017)")

    backend = package_deps(json.loads((root / "apps/backend/package.json").read_text(encoding="utf-8")))
    versions = set()
    for dep, spec in backend.items():
        if not dep.startswith("@medusajs/"):
            continue
        if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", spec):
            findings.append(f"apps/backend: {dep} is not an exact version ({spec})")
        elif dep not in SEPARATE_VERSIONING:
            versions.add(spec)
    if len(versions) > 1:
        findings.append(f"apps/backend: Medusa packages on different versions: {sorted(versions)}")

    cfg = (root / "apps/backend/medusa-config.ts").read_text(encoding="utf-8")
    for ee in EE_PACKAGES:
        if ee in cfg or re.search(r"licen[cs]e[_-]?key", cfg, re.I):
            findings.append(f"medusa-config.ts mentions {ee if ee in cfg else 'a licence key'} (D-017)")
            break
    return findings


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    a = p.parse_args(argv)
    try:
        findings = check(Path(a.root))
    except (OSError, ValueError, UnicodeDecodeError):
        print("cannot read repository files (missing, unreadable or invalid)", file=sys.stderr)
        return 2
    for f in findings:
        print("DRIFT", f)
    print("no drift" if not findings else f"{len(findings)} finding(s)")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
