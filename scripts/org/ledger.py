#!/usr/bin/env python3
"""Append-only blackboard ledger (JSON lines). Same behaviour as state/ledger.sh.

usage: ledger.py append EV ID [k=v ...] | tail [N] | grep PATTERN
File: $AC_LEDGER or /mnt/project-files/state/ledger.jsonl
"""
import datetime
import json
import os
import sys

DEFAULT = "/mnt/project-files/state/ledger.jsonl"


def path():
    return os.environ.get("AC_LEDGER", DEFAULT)


def append(ev, id_, pairs, now=None):
    t = (now or datetime.datetime.now(datetime.timezone.utc)).strftime("%Y-%m-%dT%H:%MZ")
    o = {"t": t, "id": id_, "ev": ev}
    for kv in pairs:
        k, _, v = kv.partition("=")
        o[k] = v
    line = json.dumps(o, separators=(",", ":"))
    with open(path(), "a", encoding="utf-8") as f:
        f.write(line + "\n")
    return line


def lines():
    try:
        with open(path(), encoding="utf-8") as f:
            return f.read().splitlines()
    except FileNotFoundError:
        return []


def tail(n=20):
    return lines()[-n:]


def grep(pattern):
    return [x for x in lines() if pattern in x][-50:]


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    cmd = argv[1]
    if cmd == "append" and len(argv) >= 4:
        append(argv[2], argv[3], argv[4:])
    elif cmd == "tail":
        print("\n".join(tail(int(argv[2]) if len(argv) > 2 else 20)))
    elif cmd == "grep" and len(argv) >= 3:
        print("\n".join(grep(argv[2])))
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
