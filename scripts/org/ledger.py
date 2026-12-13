#!/usr/bin/env python3
"""Read the agent ledger (one JSON event per line) and print a status table.

Usage (Python 3.11+ stdlib only):
  python3 scripts/org/ledger.py status [--file F] [--open] [--id PREFIX]

Per brief ID (B<batch>-<nn>[x]) the table shows the latest DONE, REV and FAIL,
and states: dropped (DEC pick=dropped), superseded (DEC pick or note says so),
FAIL, fixes-open (latest REV on the DONE head is not ACCEPT, e.g. CHANGES or
ACCEPT_WITH_FIXES), review-open (DONE asks next=review* and no REV on that
head yet), accepted, done, reviewed (REV but no DONE in the ledger).
Fix rounds count for their base brief: by ID (B133-06-fix2, B135-08fix)
and by branch (a DONE on a task/ branch first pushed by another brief).
--open shows only FAIL, fixes-open and review-open rows.
The shared copy lives at /mnt/project-files/state/ledger.py; `ledger.sh status`
calls it.
"""
import argparse
import json
import re
import sys
from pathlib import Path

DEFAULT = Path("/mnt/project-files/state/ledger.jsonl")
BRIEF_ID = re.compile(r"^B\d+-\d+[a-z]?(?=$|-|fix)")


def load(path):
    """Events in file order; lines that are not JSON objects are skipped."""
    out = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if isinstance(o, dict) and o.get("id") and o.get("ev"):
            out.append(o)
    return out


def _short(sha):
    return (sha or "")[:8]


def _same_sha(a, b):
    a, b = (a or "").lower(), (b or "").lower()
    return bool(a and b) and (a.startswith(b) or b.startswith(a))


def base_id(i):
    """B133-06-fix2 and B135-08fix fold into B133-06 / B135-08; None if not a brief."""
    m = BRIEF_ID.match(i)
    return m.group(0) if m else None


def _accept(v):
    return str(v or "").upper() == "ACCEPT"


def status(events):
    """One dict per brief ID, sorted by batch then number.

    Fix rounds (ID suffix -fix, fix2, ...) update their base brief. A REV is
    filed under its `target`, else under its own ID if that brief has a DONE,
    else under the brief whose DONE has the same sha (a review brief that
    names itself), else under its own ID.
    """
    # A DONE on a task/ branch first pushed by another brief is a fix round
    # of that brief (B134-10-fix on task/B130-08 counts for B130-08).
    owner = {}
    briefs = []
    for e in events:
        b = base_id(str(e["id"]))
        br = str(e.get("br", ""))
        if b and e["ev"] == "DONE" and br.startswith("task/"):
            b = owner.setdefault(br, b)
        briefs.append((e, b))
    done_sha = {}
    for e, b in briefs:
        if b and e["ev"] == "DONE" and e.get("sha"):
            done_sha.setdefault(b, set()).add(e["sha"])
    rows = {}

    def row(i):
        return rows.setdefault(i, {"id": i, "done": None, "rev": None, "fail": None,
                                   "revs": [], "flags": set()})

    for e, b in briefs:
        ev = e["ev"]
        if ev == "REV":
            t = base_id(str(e.get("target", "")))
            if not t:
                if b in done_sha:
                    t = b
                else:
                    t = next((k for k, shas in done_sha.items()
                              if any(_same_sha(x, e.get("sha")) for x in shas)), b)
            if not t:
                continue
            r = row(t)
            r["rev"] = e
            r["revs"].append(e)
            continue
        if not b:
            continue
        r = row(b)
        if ev == "DONE":
            r["done"] = e
            r["fail"] = None  # a later DONE clears an earlier FAIL
        elif ev == "FAIL":
            r["fail"] = e
        elif ev == "DEC":
            pick = str(e.get("pick", "")).lower()
            if pick in ("dropped", "drop"):
                r["flags"].add("dropped")
            if "supersed" in pick or "supersed" in str(e.get("note", "")).lower():
                r["flags"].add("superseded")
    for r in rows.values():
        d = r["done"]
        if d is not None:
            on_head = [v for v in r["revs"] if _same_sha(v.get("sha"), d.get("sha"))]
            # a REV without sha filed after the latest DONE also counts for it
            on_head += [v for v in r["revs"] if not v.get("sha") and v["t"] >= d["t"]]
        else:
            on_head = r["revs"]
        r["accepted_done"] = any(_accept(v.get("v")) for v in on_head)
        last = on_head[-1] if on_head else None
        if not r["accepted_done"]:
            if last is not None:
                r["flags"].add("fixes-open")
            elif d is not None and str(d.get("next", "")).lower().startswith("review"):
                r["flags"].add("review-open")
        r["state"] = _state(r)

    def order(i):
        b, n = i[1:].split("-", 1)
        m = re.match(r"(\d+)(.*)", n)
        return (int(b), int(m.group(1)), m.group(2))
    return [rows[k] for k in sorted(rows, key=order)]


def _state(r):
    f = r["flags"]
    if "dropped" in f:
        return "dropped"
    if "superseded" in f:
        return "superseded"
    if r["fail"] is not None:
        return "FAIL"
    if "fixes-open" in f:
        return "fixes-open"
    if "review-open" in f:
        return "review-open"
    if r["accepted_done"]:
        return "accepted"
    if r["done"] is not None:
        return "done"
    return "reviewed"


def is_open(r):
    return r["state"] in ("FAIL", "fixes-open", "review-open")


def table(rows):
    lines = ["ID        STATE        DONE      REV                 FAIL"]
    for r in rows:
        d, v, f = r["done"], r["rev"], r["fail"]
        rev = ""
        if v is not None:
            rev = f"IR-{v.get('ir', '?')} {v.get('v', '?')} {v.get('h', '0')}/{v.get('m', '0')}/{v.get('l', '0')}"
        fail = (f.get("why", "") if f is not None else "")[:30]
        lines.append(f"{r['id']:<9} {r['state']:<12} {_short(d.get('sha') if d else ''):<9} {rev:<19} {fail}".rstrip())
    return "\n".join(lines)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("status")
    s.add_argument("--file", default=str(DEFAULT))
    s.add_argument("--open", action="store_true", help="only FAIL and review-open rows")
    s.add_argument("--id", default="", help="only IDs starting with this prefix")
    a = p.parse_args(argv)
    rows = [r for r in status(load(a.file)) if r["id"].startswith(a.id)]
    if a.open:
        rows = [r for r in rows if is_open(r)]
    print(table(rows))
    counts = {}
    for r in rows:
        counts[r["state"]] = counts.get(r["state"], 0) + 1
    print(" ".join(f"{k}={v}" for k, v in sorted(counts.items())) or "no rows")
    return 0


if __name__ == "__main__":
    sys.exit(main())
