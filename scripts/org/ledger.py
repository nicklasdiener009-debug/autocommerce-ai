#!/usr/bin/env python3
"""Append-only blackboard ledger (JSON lines). Same behaviour as state/ledger.sh.

usage: ledger.py append EV ID [k=v ...] | tail [N] | grep PATTERN
       ledger.py status [--file F] [--open] [--id PREFIX]
File: $AC_LEDGER or /mnt/project-files/state/ledger.jsonl
"""
import argparse
import datetime
import json
import os
import re
import sys
from pathlib import Path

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
            return [line.removesuffix("\n") for line in f]
    except FileNotFoundError:
        return []


def tail(n=20):
    return lines()[-n:]


def grep(pattern):
    return [x for x in lines() if pattern in x][-50:]


BRIEF_ID = re.compile(r"^B\d+-\d+[a-z]?(?=$|-|fix)")


def load(path):
    """Events in file order; lines that are not JSON objects are skipped."""
    out = []
    # JSON strings can contain Unicode line separators. Only physical
    # record boundaries separate ledger entries.
    with Path(path).open(encoding="utf-8") as stream:
        for line in stream:
            try:
                o = json.loads(line)
            except ValueError:
                continue
            if isinstance(o, dict) and o.get("id") and o.get("ev"):
                out.append(o)
    return out


def _short(sha):
    return str(sha or "")[:8]


def _sha(value):
    text = value.lower() if isinstance(value, str) else ""
    return text if re.fullmatch(r"[a-f0-9]{7,40}", text) else ""


def base_id(i):
    """B133-06-fix2 and B135-08fix fold into B133-06 / B135-08; None if not a brief."""
    m = BRIEF_ID.match(i)
    return m.group(0) if m else None


def _accept(v):
    return str(v or "").upper() == "ACCEPT"


def status(events):
    """Fold fixes into their brief and bind the latest review to the current head.

    A review without a target can be matched by its own brief or by a unique
    commit. A short SHA must resolve to just one known commit. A missing or
    ambiguous SHA never establishes acceptance.
    """
    owner = {}
    aliases = {}
    briefs = []
    done_sha = {}
    for e in events:
        b = base_id(str(e["id"]))
        br = str(e.get("br", ""))
        if b and e["ev"] == "DONE":
            original = b
            if br.startswith("task/"):
                b = owner.setdefault(br, b)
            aliases.setdefault(original, set()).add(b)
            sha = _sha(e.get("sha"))
            if sha:
                done_sha.setdefault(b, set()).add(sha)
        briefs.append((e, b))

    # A short and a full spelling of one commit should not make it ambiguous.
    known = {sha for shas in done_sha.values() for sha in shas}
    known.update(sha for e, _ in briefs if e["ev"] == "REV" and (sha := _sha(e.get("sha"))))
    prefixes = {sha[:n] for sha in known for n in range(7, len(sha))}
    heads = known - prefixes

    def resolve(value):
        sha = _sha(value)
        if not sha:
            return None
        matches = [h for h in heads if h.startswith(sha)]
        return matches[0] if len(matches) == 1 else None

    def canonical(brief):
        owners = aliases.get(brief, {brief})
        return next(iter(owners)) if len(owners) == 1 else None

    rows = {}

    def row(i):
        return rows.setdefault(i, {"id": i, "done": None, "rev": None, "fail": None,
                                   "flags": set(), "reports": []})

    for e, b in briefs:
        ev = e["ev"]
        if ev == "REV":
            head = resolve(e.get("sha"))
            target = canonical(base_id(str(e.get("target", ""))))
            b = canonical(b)
            if not target and not e.get("target"):
                if b in done_sha:
                    target = b
                elif head:
                    matches = [i for i, shas in done_sha.items()
                               if any(resolve(sha) == head for sha in shas)]
                    if len(matches) == 1:
                        target = matches[0]
                if not target and b and b not in done_sha:
                    target = b
            if not target:
                continue
            r = row(target)
            d = r["done"]
            if d is None or (head and head == resolve(d.get("sha"))):
                r["rev"] = e
            continue
        if ev != "DONE":
            b = canonical(b)
        if not b or ev not in ("DONE", "FAIL", "DEC"):
            continue
        r = row(b)
        if ev == "DONE":
            if not resolve(e.get("sha")) or resolve(e.get("sha")) != resolve((r["done"] or {}).get("sha")):
                r["rev"] = None
                r["reports"].clear()
            if e.get("ref") or e.get("rep"):
                r["reports"].append(e)
            r["done"] = e
            r["fail"] = None
        elif ev == "FAIL":
            r["fail"] = e
        elif ev == "DEC":
            pick = str(e.get("pick", "")).lower()
            if pick in ("dropped", "drop"):
                r["flags"].add("dropped")
            if "supersed" in pick or "supersed" in str(e.get("note", "")).lower():
                r["flags"].add("superseded")
    for r in rows.values():
        d, rev = r["done"], r["rev"]
        r["accepted_done"] = bool(d and rev and _accept(rev.get("v")))
        if d and not r["accepted_done"]:
            if rev is not None:
                r["flags"].add("fixes-open")
            elif str(d.get("next", "")).lower().startswith("review"):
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


def review_ids(event):
    """Return all valid IDs without prefixes, including conflicting references."""
    ids = set()
    explicit = re.fullmatch(r"(?:IR-(?:W2-)?)?([0-9]+)([a-z]?)", str(event.get("ir")))
    matches = [explicit]
    for key in ("ref", "rep"):
        path = event.get(key)
        if isinstance(path, str) and path.isprintable():
            name = path.replace("\\", "/").rsplit("/", 1)[-1]
            matches.append(re.fullmatch(r"IR-W2-([0-9]+)([a-z]?)(?:-.+)?\.md", name))
    for match in matches:
        if match:
            try:
                ids.add(f"{int(match[1])}{match[2]}")
            except ValueError:
                # The decimal string exceeds Python's integer conversion limit.
                continue
    return ids


def ir_of(event):
    ids = review_ids(event)
    return next(iter(ids)) if len(ids) == 1 else ""


def table(rows):
    lines = ["ID        STATE        DONE      REV                 FAIL"]
    for r in rows:
        d, v, f = r["done"], r["rev"], r["fail"]
        rev = ""
        if v is not None:
            ir = ir_of(v)
            tag = f"IR-{ir} " if ir else ""
            rev = f"{tag}{v.get('v', '?')} {v.get('h', '0')}/{v.get('m', '0')}/{v.get('l', '0')}"
        fail = str((f or {}).get("why", ""))[:30]
        lines.append(f"{r['id']:<9} {r['state']:<12} {_short(d.get('sha') if d else ''):<9} {rev:<19} {fail}".rstrip())
    return "\n".join(lines)


def _status_cli(argv):
    s = argparse.ArgumentParser(prog="ledger.py status", description="Show the latest status of each brief")
    s.add_argument("--file", default=path())
    s.add_argument("--open", action="store_true", help="show only FAIL, fixes-open and review-open rows")
    s.add_argument("--id", default="", help="only IDs starting with this prefix")
    a = s.parse_args(argv)
    try:
        events = load(a.file)
    except OSError as e:
        s.error(str(e))
    rows = [r for r in status(events) if r["id"].startswith(a.id)]
    if a.open:
        rows = [r for r in rows if is_open(r)]
    print(table(rows))
    counts = {}
    for r in rows:
        counts[r["state"]] = counts.get(r["state"], 0) + 1
    print(" ".join(f"{k}={v}" for k, v in sorted(counts.items())) or "no rows")
    return 0


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    cmd = argv[1]
    if cmd == "status":
        return _status_cli(argv[2:])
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
