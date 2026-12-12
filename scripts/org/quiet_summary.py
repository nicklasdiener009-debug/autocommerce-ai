#!/usr/bin/env python3
"""Summarise a noisy command log: counts, failing items with first error lines, log path.

Called by scripts/org/quiet.sh as: quiet_summary.py LOG EXIT_CODE SECONDS COMMAND.
Understands jest, vitest, tsc, eslint, playwright, next build and medusa build; anything
else gets the exit code and the last lines. Standard library only.
"""
from __future__ import annotations

import os
import re
import sys

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
MAX = int(os.environ.get("AC_QUIET_MAX", "15"))
TAIL = 12


def clean(text: str) -> list[str]:
    return [ANSI.sub("", ln).rstrip("\r") for ln in text.splitlines()]


def jest(lines: list[str]) -> list[str] | None:
    totals = [ln.strip() for ln in lines if re.match(r"\s*(Tests|Test Suites):\s", ln)]
    if not totals:
        return None
    out = totals[:]
    seen: set[str] = set()
    i = 0
    while i < len(lines) and len(seen) < MAX:
        ln = lines[i]
        if ln.startswith("  ● ") and "›" in ln and ln.strip() not in seen:
            seen.add(ln.strip())
            out.append(ln.strip())
            shown = 0
            for nxt in lines[i + 1 : i + 14]:
                if nxt.startswith("  ● "):
                    break
                if nxt.strip() and shown < 3:
                    out.append("    " + nxt.strip()[:200])
                    shown += 1
        elif re.match(r"\s*FAIL ", ln) and ln.strip() not in seen:
            seen.add(ln.strip())
            out.append(ln.strip())
        i += 1
    return out


def vitest(lines: list[str]) -> list[str] | None:
    totals = [ln.strip() for ln in lines if re.match(r"\s*(Test Files|Tests)\s+\d", ln)]
    if not totals:
        return None
    out = totals[:]
    n = 0
    for i, ln in enumerate(lines):
        if re.match(r"\s*(FAIL|×|✗)\s", ln) and n < MAX:
            out.append(ln.strip()[:200])
            n += 1
            for nxt in lines[i + 1 : i + 3]:
                if "Error" in nxt:
                    out.append("    " + nxt.strip()[:200])
                    break
    return out


def playwright(lines: list[str]) -> list[str] | None:
    totals = [ln.strip() for ln in lines if re.match(r"\s*\d+ (failed|passed|flaky|skipped|did not run)\b", ln)]
    if not totals:
        return None
    out = totals[:]
    n = 0
    for i, ln in enumerate(lines):
        if re.match(r"\s*\d+\) \[?[\w-]*\]? ?›", ln) and n < MAX:
            out.append(ln.strip()[:220])
            n += 1
            for nxt in lines[i + 1 : i + 8]:
                if re.search(r"Error|expect", nxt):
                    out.append("    " + nxt.strip()[:200])
                    break
    return out


def tsc(lines: list[str]) -> list[str] | None:
    errs = [ln.strip() for ln in lines if re.search(r"\berror TS\d+:", ln)]
    if not errs:
        return None
    return [f"tsc: {len(errs)} error(s)"] + [e[:220] for e in errs[:MAX]]


def eslint(lines: list[str]) -> list[str] | None:
    summ = [ln.strip() for ln in lines if re.match(r"\s*✖ \d+ problems?", ln)]
    if not summ:
        return None
    out = summ[:]
    file = ""
    n = 0
    for ln in lines:
        if ln and not ln.startswith(" ") and ("/" in ln or ln.endswith((".ts", ".tsx", ".js", ".mjs"))):
            file = ln.strip()
        elif re.match(r"\s+\d+:\d+\s+error\s", ln) and n < MAX:
            out.append(f"{file}:{ln.strip()}"[:220])
            n += 1
    return out


def build(lines: list[str]) -> list[str] | None:
    hits = [ln.strip()[:200] for ln in lines if re.search(r"\b(Failed to compile|Build error|Type error|Module not found|error:|ERR_)", ln)]
    return (["build output errors:"] + hits[:MAX]) if hits else None


def has_items(body: list[str]) -> bool:
    """True when the body holds at least one extracted failure item, not just count lines."""
    return any(ln.startswith(("●", "FAIL", "×", "✗", "  ", "    ")) or re.match(r"\s*\d+\) ", ln) or ".ts" in ln for ln in body[2:]) or len(body) > 3


ENVWORD = re.compile(r"\b([A-Za-z_][A-Za-z0-9_]*)=\S+")


def main() -> int:
    log, code, secs, cmd = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
    with open(log, encoding="utf-8", errors="replace") as fh:
        lines = clean(fh.read())
    body = None
    for fn in (jest, vitest, playwright, tsc, eslint, build):
        body = fn(lines)
        if body:
            break
    if body is None and code == 0:
        body = []
    elif body is None:
        body = [f"(no known format) last {TAIL} lines:"] + [ln[:200] for ln in lines[-TAIL:] if ln.strip()]
    elif code != 0 and not has_items(body):
        body += [ln[:200] for ln in lines[-TAIL:] if ln.strip()]
    shown = ENVWORD.sub("\\1=***", cmd)
    print(f"[quiet] {'PASS' if code == 0 else 'FAIL'} exit={code} {secs}s lines={len(lines)} cmd: {shown[:120]}")
    for ln in body:
        print(ln)
    print(f"[quiet] full log: {log}  (grep/tail it; do not cat it)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
