#!/usr/bin/env python3
"""Filter AutoCommerce backend logs by request id, event, scope or level (B138-04).

Usage:
    python3 scripts/org/logq.py [FILE ...] [--id ID] [--event EV] [--scope S]
                                [--level L] [--json] [--count]

Reads the files (or stdin) line by line. Understands the three line shapes in
docs/ops/logging.md: Medusa's JSON logger lines {"level","message",...} whose
message is a formatLog line "[scope] event k=v ... request_id=ID", Medusa's
JSON access log {"level":"http","request_id":...}, and plain formatLog text
lines (development). Lines that match none are skipped. --event takes a
shell glob (start.* ) or an exact event. Output is one compact line per match
(or JSON objects with --json); --count prints only the number of matches.
Standard library only (scripts/ rule).
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import re
import sys
from typing import Iterable, Iterator

FORMAT_RE = re.compile(r"^\[(?P<scope>[A-Za-z0-9_.:-]+)\] (?P<event>[A-Za-z0-9_.:-]+)(?P<rest>(?: \S+=\S*)*)\s*$")
PAIR_RE = re.compile(r"(\S+?)=(\S*)")


def parse_line(line: str) -> dict | None:
    """One log line -> {level, scope, event, fields, request_id, raw} or None."""
    raw = line.rstrip("\n")
    text = raw.strip()
    if not text:
        return None
    level = None
    timestamp = None
    message = text
    if text.startswith("{"):
        try:
            obj = json.loads(text)
        except ValueError:
            return None
        if not isinstance(obj, dict):
            return None
        level = obj.get("level")
        timestamp = obj.get("timestamp")
        if obj.get("level") == "http" and "path" in obj:
            rid = obj.get("request_id")
            return {
                "level": "http",
                "timestamp": timestamp,
                "scope": "http",
                "event": "access",
                "fields": {k: obj[k] for k in ("method", "path", "status", "duration") if k in obj},
                "request_id": rid if rid and rid != "-" else None,
                "raw": raw,
            }
        message = obj.get("message")
        if not isinstance(message, str):
            return None
    m = FORMAT_RE.match(message.strip())
    if not m:
        return None
    fields = dict(PAIR_RE.findall(m.group("rest")))
    return {
        "level": level,
        "timestamp": timestamp,
        "scope": m.group("scope"),
        "event": m.group("event"),
        "fields": fields,
        "request_id": fields.get("request_id"),
        "raw": raw,
    }


def matches(rec: dict, args: argparse.Namespace) -> bool:
    if args.id and rec["request_id"] != args.id:
        return False
    if args.scope and rec["scope"] != args.scope:
        return False
    if args.level and rec["level"] != args.level:
        return False
    if args.event and not fnmatch.fnmatchcase(rec["event"], args.event):
        return False
    return True


def query(lines: Iterable[str], args: argparse.Namespace) -> Iterator[dict]:
    for line in lines:
        rec = parse_line(line)
        if rec and matches(rec, args):
            yield rec


def compact(rec: dict) -> str:
    parts = [p for p in (rec.get("timestamp"), rec.get("level")) if p]
    fields = " ".join(f"{k}={v}" for k, v in rec["fields"].items() if k != "request_id")
    head = " ".join(parts)
    body = f"[{rec['scope']}] {rec['event']}" + (f" {fields}" if fields else "")
    return f"{head} {body}".strip()


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("files", nargs="*", help="log files (default: stdin)")
    p.add_argument("--id", help="request id (X-Request-Id / request_id)")
    p.add_argument("--event", help="event name or glob, e.g. 'start.*'")
    p.add_argument("--scope", help="formatLog scope, e.g. checkout")
    p.add_argument("--level", help="logger level, e.g. warn, error, http")
    p.add_argument("--json", action="store_true", help="print matches as JSON lines")
    p.add_argument("--count", action="store_true", help="print only the number of matches")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    def lines() -> Iterator[str]:
        if not args.files:
            yield from sys.stdin
            return
        for f in args.files:
            with open(f, encoding="utf-8", errors="replace") as fh:
                yield from fh

    n = 0
    for rec in query(lines(), args):
        n += 1
        if args.count:
            continue
        if args.json:
            out = {k: v for k, v in rec.items() if k != "raw"}
            print(json.dumps(out, sort_keys=True))
        else:
            print(compact(rec))
    if args.count:
        print(n)
    return 0 if n else 1


if __name__ == "__main__":
    sys.exit(main())
