#!/usr/bin/env python3
"""Secret scan over git-tracked files (B119-02). Prints a summary only: pattern
name, file and line number, never the matched text. Exit 1 on any hit.
Patterns are built by concatenation so this file does not match itself.
Usage: python3 scripts/ops/secret_scan.py [--root DIR]
"""
import argparse
import re
import subprocess
import sys
from pathlib import Path

PATTERNS = {
    "stripe_live_key": r"\b(?:sk|rk)_" + r"live_[0-9A-Za-z]{16,}",
    "stripe_webhook_secret": r"\bwhsec" + r"_[0-9A-Za-z]{16,}",
    "aws_access_key": r"\bAK" + r"IA[0-9A-Z]{16}\b",
    "github_token": r"\bgh[pousr]" + r"_[0-9A-Za-z]{30,}",
    "private_key_block": r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIV" + r"ATE KEY-----",
    "slack_token": r"\bxox[abprs]" + r"-[0-9A-Za-z-]{10,}",
    "google_api_key": r"\bAI" + r"za[0-9A-Za-z_-]{35}\b",
    "generic_assignment": r"(?i)\b(?:secret|api[_-]?key|password|token)\b\s*[:=]\s*[\"'][A-Za-z0-9/+_=-]{24,}[\"']",
}
COMPILED = {k: re.compile(v) for k, v in PATTERNS.items()}
SKIP_SUFFIX = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".woff", ".woff2", ".lock"}
MAX_BYTES = 1_000_000
# Known fake fixtures (preflight tests feed live-looking dummy keys on purpose).
ALLOW_FILES = {"scripts/tests/test_preflight.py"}


def scan(root: Path) -> list[tuple[str, str, int]]:
    out = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=True
    ).stdout.decode().split("\0")
    hits: list[tuple[str, str, int]] = []
    for rel in filter(None, out):
        if rel in ALLOW_FILES:
            continue
        p = root / rel
        if p.suffix.lower() in SKIP_SUFFIX or not p.is_file() or p.stat().st_size > MAX_BYTES:
            continue
        try:
            text = p.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        for n, line in enumerate(text.splitlines(), 1):
            for name, rx in COMPILED.items():
                if rx.search(line):
                    hits.append((name, rel, n))
    return hits


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    hits = scan(Path(ap.parse_args().root))
    for name, rel, n in hits:
        print(f"{name}\t{rel}:{n}")
    print(f"secret_scan: {len(hits)} hit(s)")
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main())
