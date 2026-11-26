#!/usr/bin/env python3
"""Lightweight documentation validator (Python 3.11+, stdlib only).

Usage: python3 scripts/check_docs.py [--only-existing] [--root DIR] [--manifest FILE]

Checks (see docs/org/reports/PROMPT-001/CONTRACT-repo-layout.md):
  1. broken relative Markdown links (files and #anchors)
  2. required documents present (scripts/docs_manifest.json)
  3. duplicate authoritative docs (two files with `Status: authoritative`
     and the same `Topic:` in the front block under the H1)
  4. required sections per document (manifest)

Exit 0 when valid; exit 1 with one line per problem: `path:line: message`.
`--only-existing` skips check 2 (for use inside a single worktree).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_ROOT = SCRIPT_DIR.parent
DEFAULT_MANIFEST = SCRIPT_DIR / "docs_manifest.json"

FENCE_RE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
HEADING_RE = re.compile(r"^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$")
CODE_SPAN_RE = re.compile(r"(`+)(?:.+?)\1")
LINK_RE = re.compile(
    r"!?\[(?:[^\]\\]|\\.)*\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))*)>?(?:\s+(?:\"[^\"]*\"|'[^']*'))?\s*\)"
)
REFDEF_RE = re.compile(r"^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s+.*)?$")
SCHEME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")
FRONT_RE = re.compile(r"^(Status|Owner|Topic):[ \t]*(.*?)[ \t]*$")


def iter_lines(text: str):
    """Yield (lineno, line, in_fence) for every line of text."""
    fence = None
    for no, line in enumerate(text.splitlines(), 1):
        m = FENCE_RE.match(line)
        if fence is None:
            if m:
                fence = m.group(1)[0] * 3
                yield no, line, True
                continue
            yield no, line, False
        else:
            yield no, line, True
            if m and m.group(1)[0] == fence[0] and line.strip().strip(fence[0]) == "":
                fence = None


def github_slug(heading: str) -> str:
    text = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", heading)  # links -> text
    text = text.replace("`", "")
    text = text.strip().lower()
    text = re.sub(r"[^\w\- ]", "", text)
    return text.replace(" ", "-")


def headings(text: str) -> list[tuple[int, str]]:
    out = []
    for no, line, in_fence in iter_lines(text):
        if in_fence:
            continue
        m = HEADING_RE.match(line)
        if m:
            out.append((no, m.group(2)))
    return out


def anchors(text: str) -> set[str]:
    seen: dict[str, int] = {}
    result = set()
    for _, h in headings(text):
        slug = github_slug(h)
        n = seen.get(slug, 0)
        seen[slug] = n + 1
        result.add(slug if n == 0 else f"{slug}-{n}")
    return result


def extract_links(text: str):
    """Yield (lineno, target) for Markdown links outside code."""
    for no, line, in_fence in iter_lines(text):
        if in_fence:
            continue
        stripped = CODE_SPAN_RE.sub("", line)
        m = REFDEF_RE.match(stripped)
        if m:
            yield no, m.group(1)
            continue
        for lm in LINK_RE.finditer(stripped):
            yield no, lm.group(1)


def check_links(root: Path, files: list[Path], cache: dict[Path, str]) -> list[str]:
    problems = []
    anchor_cache: dict[Path, set[str]] = {}
    for f in files:
        rel = f.relative_to(root).as_posix()
        for no, target in extract_links(cache[f]):
            if not target or SCHEME_RE.match(target):  # http(s), mailto, etc.
                continue
            path_part, _, frag = target.partition("#")
            path_part = unquote(path_part)
            frag = unquote(frag)
            if path_part == "":
                dest = f
            elif path_part.startswith("/"):
                dest = root / path_part.lstrip("/")
            else:
                dest = f.parent / path_part
            try:
                resolved = dest.resolve()
            except OSError:
                resolved = dest
            if not resolved.exists():
                problems.append(f"{rel}:{no}: broken link '{target}' (file not found)")
                continue
            if frag and resolved.is_file() and resolved.suffix.lower() == ".md":
                if resolved not in anchor_cache:
                    text = cache.get(resolved)
                    if text is None:
                        text = resolved.read_text(encoding="utf-8", errors="replace")
                    anchor_cache[resolved] = anchors(text)
                if frag.lower() not in anchor_cache[resolved]:
                    problems.append(f"{rel}:{no}: broken anchor '#{frag}' in '{target}'")
    return problems


def check_required(root: Path, manifest: dict) -> list[str]:
    return [
        f"{p}:1: required document missing"
        for p in manifest.get("required_documents", [])
        if not (root / p).is_file()
    ]


def front_block(text: str) -> tuple[dict[str, str], dict[str, int]]:
    """Return ({key: value}, {key: lineno}) of Status/Owner/Topic lines under the H1."""
    lines = text.splitlines()
    i = 0
    while i < len(lines) and not lines[i].startswith("# "):
        if lines[i].strip():
            return {}, {}
        i += 1
    i += 1
    values: dict[str, str] = {}
    where: dict[str, int] = {}
    while i < len(lines):
        if not lines[i].strip():
            if values:
                break
            i += 1
            continue
        m = FRONT_RE.match(lines[i])
        if not m:
            break
        values.setdefault(m.group(1), m.group(2))
        where.setdefault(m.group(1), i + 1)
        i += 1
    return values, where


def check_duplicates(root: Path, files: list[Path], cache: dict[Path, str]) -> list[str]:
    owners: dict[str, list[tuple[str, int]]] = {}
    for f in files:
        vals, where = front_block(cache[f])
        if vals.get("Status", "").strip().lower() == "authoritative" and vals.get("Topic"):
            owners.setdefault(vals["Topic"].strip().lower(), []).append(
                (f.relative_to(root).as_posix(), where["Topic"])
            )
    problems = []
    for topic, claims in sorted(owners.items()):
        if len(claims) > 1:
            names = ", ".join(c[0] for c in claims)
            for path, line in claims:
                problems.append(
                    f"{path}:{line}: duplicate authoritative document for Topic '{topic}' ({names})"
                )
    return problems


def check_sections(root: Path, manifest: dict) -> list[str]:
    problems = []
    for path, wanted in sorted(manifest.get("required_sections", {}).items()):
        f = root / path
        if not f.is_file():
            continue  # absence is reported by the required-documents check
        have = {github_slug(h) for _, h in headings(f.read_text(encoding="utf-8", errors="replace"))}
        for section in wanted:
            if github_slug(section) not in have:
                problems.append(f"{path}:1: required section '{section}' missing")
    return problems


def collect_markdown(root: Path) -> list[Path]:
    files = sorted((root / "docs").rglob("*.md")) if (root / "docs").is_dir() else []
    for name in ("README.md", "CLAUDE.md"):
        if (root / name).is_file():
            files.append(root / name)
    return files


def run(root: Path, manifest_path: Path, only_existing: bool) -> list[str]:
    root = root.resolve()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    files = collect_markdown(root)
    cache = {f.resolve(): f.read_text(encoding="utf-8", errors="replace") for f in files}
    files = [f.resolve() for f in files]
    problems: list[str] = []
    problems += check_links(root, files, cache)
    if not only_existing:
        problems += check_required(root, manifest)
    problems += check_duplicates(root, files, cache)
    problems += check_sections(root, manifest)
    return problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--only-existing", action="store_true",
                    help="skip the 'required document missing' check")
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT, help="repository root")
    ap.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    args = ap.parse_args(argv)
    problems = run(args.root, args.manifest, args.only_existing)
    for p in problems:
        print(p)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
