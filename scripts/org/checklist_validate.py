#!/usr/bin/env python3
"""Validate repository checklist files in format ac-checklist/2 (Python 3.11+, stdlib only).

Usage: python3 scripts/org/checklist_validate.py [FILE ...]

With no arguments every docs/org/checklist/*.json under the repository root is
validated. The contract is docs/org/checklist/SCHEMA.md.

Exit 0 when every file is valid (prints `ok: <file> (<n> requirements)`),
exit 1 with one line per problem (`<file>: <id or $>: <problem>`),
exit 2 for usage, IO or JSON-parse errors.
"""
from __future__ import annotations

import json
import re
import sys
from datetime import datetime
from pathlib import Path

SCHEMA = "ac-checklist/2"
ROOT = Path(__file__).resolve().parent.parent.parent

ID_RE = re.compile(r"[A-Z0-9][A-Z0-9-]*", re.ASCII)
TS_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", re.ASCII)
PR_RE = re.compile(r"[1-9][0-9]*", re.ASCII)

TOP_KEYS = {
    "schema": str, "title": str, "updated_at": str,
    "last_reconciliation": (str, type(None)),
    "requirements": list, "reconciliations": list,
}
PRIORITIES = ("P0", "P1", "P2", "P3")
STATUSES = (
    "NOT STARTED", "READY", "IN PROGRESS", "IMPLEMENTED", "AWAITING REVIEW",
    "REVISION REQUIRED", "AWAITING VERIFICATION", "VERIFIED", "BLOCKED",
    "DEFERRED BY OWNER", "ACCEPTED RISK", "NOT APPLICABLE",
)
EVIDENCE_CLASSES = (
    "independently-reproduced", "agent-reported", "owner-confirmed",
    "recovered-record", "simulated", "environment-blocked", "not-tested",
)
ORIGINS = ("recovered", "reconstructed", "new")
EVIDENCE_STATUSES = (
    "VERIFIED", "IMPLEMENTED", "AWAITING REVIEW", "AWAITING VERIFICATION", "ACCEPTED RISK",
)
NON_EMPTY = ("programme", "stage", "title")
NO_PAD = ("id", "programme", "stage", "title", "agent", "priority", "status")
STR_FIELDS = ("agent", "evidence", "tests", "reviewer", "blocker")
LIST_FIELDS = ("depends_on", "files", "commits", "prs")
REQ_FIELDS = {
    "id", "programme", "stage", "title", "priority", "depends_on", "agent", "status",
    "evidence_class", "evidence", "files", "commits", "prs", "tests", "reviewer",
    "blocker", "origin", "history", "last_reconciled",
}
HISTORY_FIELDS = {"at", "from", "to", "by", "note"}
REC_FIELDS = {
    "id", "requested_at", "started_at", "finished_at", "trigger", "summary",
    "changed", "blockers",
}
REC_TIMES = ("requested_at", "started_at", "finished_at")
TRIGGERS = ("button", "owner-message", "ceo")
CHANGED_FIELDS = {"id", "from", "to"}


class UsageError(Exception):
    pass


def _ts_ok(value):
    if not isinstance(value, str) or not TS_RE.fullmatch(value):
        return False
    try:
        datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return False
    return True


def _str_list(value):
    return isinstance(value, list) and all(isinstance(x, str) for x in value)


def _unknown(obj, allowed, where, out):
    for key in sorted(k for k in obj if k not in allowed):
        out(where, "unknown field %r" % (key,))


def _check_history(rid, req, out):
    history = req.get("history")
    if not isinstance(history, list):
        out(rid, "history must be an array")
        return
    if not history:
        out(rid, "history must not be empty")
        return
    for i, entry in enumerate(history):
        if not isinstance(entry, dict):
            out(rid, "history[%d] must be an object" % i)
            continue
        _unknown(entry, HISTORY_FIELDS, rid, lambda w, m, i=i: out(w, "history[%d]: %s" % (i, m)))
        for key in sorted(HISTORY_FIELDS - set(entry)):
            out(rid, "history[%d]: missing field %r" % (i, key))
        if "at" in entry and not _ts_ok(entry["at"]):
            out(rid, "history[%d].at must be YYYY-MM-DDTHH:MM:SSZ, got %r" % (i, entry["at"]))
        if "from" in entry and entry["from"] is not None and entry["from"] not in STATUSES:
            out(rid, "history[%d].from is not a valid status or null: %r" % (i, entry["from"]))
        if "to" in entry and entry["to"] not in STATUSES:
            out(rid, "history[%d].to is not a valid status: %r" % (i, entry["to"]))
        for key in ("by", "note"):
            if key in entry and not isinstance(entry[key], str):
                out(rid, "history[%d].%s must be a string" % (i, key))
    last = history[-1]
    if isinstance(last, dict) and "to" in last and last["to"] != req.get("status"):
        out(rid, "last history entry to=%r does not equal status %r" % (last["to"], req.get("status")))


def _check_requirement(req, out):
    rid = req.get("id") if isinstance(req.get("id"), str) else "$"
    _unknown(req, REQ_FIELDS, rid, out)
    for key in sorted(REQ_FIELDS - set(req)):
        out(rid, "missing field %r" % (key,))
    if "id" in req:
        if not isinstance(req["id"], str):
            out(rid, "id must be a string")
        elif not ID_RE.fullmatch(req["id"]):
            out(rid, "id does not match ^[A-Z0-9][A-Z0-9-]*$")
    for key in NON_EMPTY:
        if key in req and (not isinstance(req[key], str) or not req[key].strip()):
            out(rid, "%s must be a non-empty string" % key)
    for key in NO_PAD:
        if isinstance(req.get(key), str) and req[key] != req[key].strip():
            out(rid, "%s must not have leading or trailing whitespace" % key)
    for key in STR_FIELDS:
        if key in req and not isinstance(req[key], str):
            out(rid, "%s must be a string" % key)
    if "prs" in req and _str_list(req["prs"]):
        for pr in req["prs"]:
            if not PR_RE.fullmatch(pr):
                out(rid, "prs entries must be PR numbers as strings, got %r" % (pr,))
    for key in LIST_FIELDS:
        if key in req and not _str_list(req[key]):
            out(rid, "%s must be an array of strings" % key)
    for key, allowed in (("priority", PRIORITIES), ("status", STATUSES),
                         ("evidence_class", EVIDENCE_CLASSES), ("origin", ORIGINS)):
        if key in req and req[key] not in allowed:
            out(rid, "%s must be one of %s, got %r" % (key, ", ".join(allowed), req[key]))
    status = req.get("status")
    def filled(key):
        return isinstance(req.get(key), str) and req[key].strip() != ""
    if status in EVIDENCE_STATUSES and not filled("evidence"):
        out(rid, "status %s requires non-empty evidence" % status)
    if status == "VERIFIED" and not filled("reviewer"):
        out(rid, "status VERIFIED requires non-empty reviewer")
    if status == "BLOCKED" and not filled("blocker"):
        out(rid, "status BLOCKED requires non-empty blocker")
    if "last_reconciled" in req and req["last_reconciled"] is not None \
            and not _ts_ok(req["last_reconciled"]):
        out(rid, "last_reconciled must be null or YYYY-MM-DDTHH:MM:SSZ, got %r" % (req["last_reconciled"],))
    if "history" in req:
        _check_history(rid, req, out)


def _find_cycles(graph):
    """Return one example cycle (list of ids, first == last) per strongly connected component."""
    index, low, on_stack, stack, sccs = {}, {}, set(), [], []
    counter = 0
    for root in sorted(graph):
        if root in index:
            continue
        index[root] = low[root] = counter
        counter += 1
        stack.append(root)
        on_stack.add(root)
        work = [(root, iter(graph[root]))]
        while work:
            node, it = work[-1]
            advanced = False
            for nxt in it:
                if nxt not in graph:
                    continue
                if nxt not in index:
                    index[nxt] = low[nxt] = counter
                    counter += 1
                    stack.append(nxt)
                    on_stack.add(nxt)
                    work.append((nxt, iter(graph[nxt])))
                    advanced = True
                    break
                if nxt in on_stack:
                    low[node] = min(low[node], index[nxt])
            if advanced:
                continue
            work.pop()
            if work:
                parent = work[-1][0]
                low[parent] = min(low[parent], low[node])
            if low[node] == index[node]:
                comp = []
                while True:
                    w = stack.pop()
                    on_stack.discard(w)
                    comp.append(w)
                    if w == node:
                        break
                if len(comp) > 1:
                    sccs.append(set(comp))
    cycles = []
    for comp in sorted(sccs, key=min):
        start = min(comp)
        parent, queue, found = {start: None}, [start], None
        for node in queue:
            for nxt in graph[node]:
                if nxt == start:
                    found = node
                    break
                if nxt in comp and nxt not in parent:
                    parent[nxt] = node
                    queue.append(nxt)
            if found is not None:
                break
        path = []
        while found is not None:
            path.append(found)
            found = parent[found]
        cycles.append(path[::-1] + [start])
    return cycles


def _check_reconciliation(rec, out):
    rid = rec.get("id") if isinstance(rec.get("id"), str) else "$"
    where = "reconciliation %s" % rid if rid != "$" else "$"
    _unknown(rec, REC_FIELDS, where, out)
    for key in sorted(REC_FIELDS - set(rec)):
        out(where, "missing field %r" % (key,))
    if "id" in rec and (not isinstance(rec["id"], str) or not rec["id"].strip()):
        out(where, "id must be a non-empty string")
    for key in REC_TIMES:
        if key in rec and not _ts_ok(rec[key]):
            out(where, "%s must be YYYY-MM-DDTHH:MM:SSZ, got %r" % (key, rec[key]))
    if "trigger" in rec and rec["trigger"] not in TRIGGERS:
        out(where, "trigger must be one of %s, got %r" % (", ".join(TRIGGERS), rec["trigger"]))
    if "summary" in rec and not isinstance(rec["summary"], str):
        out(where, "summary must be a string")
    if "blockers" in rec and not _str_list(rec["blockers"]):
        out(where, "blockers must be an array of strings")
    if "changed" in rec:
        if not isinstance(rec["changed"], list):
            out(where, "changed must be an array")
            return
        for i, ch in enumerate(rec["changed"]):
            if not isinstance(ch, dict):
                out(where, "changed[%d] must be an object" % i)
                continue
            _unknown(ch, CHANGED_FIELDS, where, lambda w, m, i=i: out(w, "changed[%d]: %s" % (i, m)))
            for key in sorted(CHANGED_FIELDS - set(ch)):
                out(where, "changed[%d]: missing field %r" % (i, key))
            if "id" in ch and not isinstance(ch["id"], str):
                out(where, "changed[%d].id must be a string" % i)
            if "from" in ch and ch["from"] is not None and ch["from"] not in STATUSES:
                out(where, "changed[%d].from is not a valid status or null: %r" % (i, ch["from"]))
            if "to" in ch and ch["to"] not in STATUSES:
                out(where, "changed[%d].to is not a valid status: %r" % (i, ch["to"]))


def _check_encodable(data, out):
    """Report every string (key or value) that cannot be encoded as UTF-8."""
    todo = [("$", data)]
    while todo:
        path, node = todo.pop()
        if isinstance(node, str):
            try:
                node.encode("utf-8")
            except UnicodeEncodeError:
                out("$", "string at %s is not valid UTF-8 (lone surrogate)" % path)
        elif isinstance(node, list):
            todo.extend(("%s[%d]" % (path, i), v) for i, v in enumerate(node))
        elif isinstance(node, dict):
            for k, v in node.items():
                if isinstance(k, str):
                    try:
                        k.encode("utf-8")
                    except UnicodeEncodeError:
                        out("$", "key at %s is not valid UTF-8 (lone surrogate)" % path)
                todo.append(("%s.%s" % (path, k), v))


def validate_data(data):
    """Return a list of (where, problem) tuples for a parsed checklist."""
    problems = []
    def out(where, msg):
        problems.append((where, msg))
    _check_encodable(data, out)

    if not isinstance(data, dict):
        out("$", "top level must be an object")
        return problems
    _unknown(data, TOP_KEYS, "$", out)
    for key, typ in TOP_KEYS.items():
        if key not in data:
            out("$", "missing field %r" % key)
        elif not isinstance(data[key], typ):
            out("$", "%s has wrong type" % key)
    if isinstance(data.get("schema"), str) and data["schema"] != SCHEMA:
        out("$", "schema must be %r, got %r" % (SCHEMA, data["schema"]))
    if "updated_at" in data and isinstance(data["updated_at"], str) and not _ts_ok(data["updated_at"]):
        out("$", "updated_at must be YYYY-MM-DDTHH:MM:SSZ, got %r" % data["updated_at"])

    reqs = data.get("requirements") if isinstance(data.get("requirements"), list) else []
    ids, seen, graph = [], set(), {}
    for i, req in enumerate(reqs):
        if not isinstance(req, dict):
            out("$", "requirements[%d] must be an object" % i)
            continue
        _check_requirement(req, out)
        rid = req.get("id")
        if isinstance(rid, str):
            if rid in seen:
                out(rid, "duplicate id")
            seen.add(rid)
            ids.append(rid)
    for req in reqs:
        if not isinstance(req, dict) or not isinstance(req.get("id"), str):
            continue
        rid, deps = req["id"], req.get("depends_on")
        if not _str_list(deps):
            continue
        for dep in deps:
            if dep == rid:
                out(rid, "depends_on references itself")
            elif dep not in seen:
                out(rid, "depends_on references unknown id %r" % dep)
        graph.setdefault(rid, [d for d in deps if d != rid and d in seen])
    for cycle in _find_cycles(graph):
        out(cycle[0], "dependency cycle: %s" % " -> ".join(cycle))
    if ids != sorted(ids):
        out("$", "requirements are not sorted by id")

    recs = data.get("reconciliations") if isinstance(data.get("reconciliations"), list) else []
    rec_ids, rec_seen = [], set()
    for i, rec in enumerate(recs):
        if not isinstance(rec, dict):
            out("$", "reconciliations[%d] must be an object" % i)
            continue
        _check_reconciliation(rec, out)
        rid = rec.get("id")
        if isinstance(rid, str):
            if rid in rec_seen:
                out("$", "duplicate reconciliation id %r" % rid)
            rec_seen.add(rid)
            rec_ids.append(rid)
    last = data.get("last_reconciliation")
    if isinstance(last, str) and last not in rec_seen:
        out("$", "last_reconciliation %r does not name an existing reconciliation" % last)
    return problems


def validate_file(path):
    """Return (n_requirements, problems); raise UsageError for IO or JSON errors."""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise UsageError("%s: cannot read: %s" % (path, exc))
    dups = []

    def hook(pairs):
        seen = set()
        for k, _ in pairs:
            if k in seen:
                ident = next((v for kk, v in pairs if kk == "id"), None)
                dups.append((ident if isinstance(ident, str) else "$",
                             "duplicate key %s" % json.dumps(k)))
            seen.add(k)
        return dict(pairs)

    try:
        data = json.loads(text, object_pairs_hook=hook)
    except (ValueError, RecursionError) as exc:
        raise UsageError("%s: invalid JSON: %s" % (path, exc))
    n = len(data["requirements"]) if isinstance(data, dict) \
        and isinstance(data.get("requirements"), list) else 0
    return n, dups + validate_data(data)


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(errors="backslashreplace")
            except (ValueError, OSError):
                pass
    argv = sys.argv[1:] if argv is None else argv
    if any(a.startswith("-") for a in argv):
        print("usage: checklist_validate.py [FILE ...]", file=sys.stderr)
        return 2
    files = list(argv)
    if not files:
        files = sorted(str(p) for p in (ROOT / "docs" / "org" / "checklist").glob("*.json"))
        if not files:
            print("error: no checklist files found", file=sys.stderr)
            return 2
    failed, errors = False, False
    for path in files:
        try:
            n, problems = validate_file(path)
        except UsageError as exc:
            print("error: %s" % exc, file=sys.stderr)
            errors = True
            continue
        if problems:
            failed = True
            for where, msg in problems:
                print("%s: %s: %s" % (path, where, msg))
        else:
            print("ok: %s (%d requirements)" % (path, n))
    if errors:
        return 2
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
