#!/usr/bin/env python3
"""Compute checklist progress metrics.

Input is either a JSON array of {id, status} items (legacy v1) or a JSON object
with "schema": "ac-checklist/2" and a "requirements" array (v2).
Usage: checklist_progress.py FILE [--by programme|stage]  (--by is v2 only)

v2 numbers are only meaningful for files that pass scripts/org/checklist_validate.py,
which CI runs first; this script does not import or re-run the validator.
v2 percentages use round-half-up to one decimal, matching the checklist page
(Math.round(1000*n/d)/10); v1 keeps its original rounding.
"""
import json
import sys

STATUSES = (
    "NOT STARTED",
    "IN PROGRESS",
    "WAITING FOR DEPENDENCY",
    "WAITING FOR REVIEW",
    "REVISION REQUIRED",
    "COMPLETED",
    "VERIFIED",
    "BLOCKED",
    "NOT APPLICABLE",
)
_IMPLEMENTED = ("COMPLETED", "WAITING FOR REVIEW", "VERIFIED")


def _pct(n, d):
    return round(100 * n / d, 1) if d else 0.0


def _pct_v2(n, d):
    """Round half up to 1 decimal using integer arithmetic (matches the page)."""
    return (2000 * n + d) // (2 * d) / 10 if d else 0.0


def compute(reqs):
    by_status = {s: 0 for s in STATUSES}
    seen = set()
    for index, item in enumerate(reqs):
        if not isinstance(item, dict):
            raise ValueError("item at index %d is not an object" % index)
        rid = item.get("id")
        if not isinstance(rid, str):
            raise ValueError("item at index %d has missing or non-string id" % index)
        if rid in seen:
            raise ValueError("duplicate id: %s" % (rid,))
        seen.add(rid)
        status = item.get("status")
        if isinstance(status, str):
            status = status.strip()
        if not isinstance(status, str) or status not in by_status:
            raise ValueError("item %s has missing or unknown status: %r" % (rid, status))
        by_status[status] += 1
    total = len(reqs)
    not_applicable = by_status["NOT APPLICABLE"]
    applicable = total - not_applicable
    implemented = sum(by_status[s] for s in _IMPLEMENTED)
    verified = by_status["VERIFIED"]
    return {
        "total": total,
        "applicable": applicable,
        "not_applicable": not_applicable,
        "implemented": implemented,
        "verified": verified,
        "outstanding": applicable - verified,
        "blocked": by_status["BLOCKED"],
        "awaiting_review": by_status["WAITING FOR REVIEW"],
        "implementation_pct": _pct(implemented, applicable),
        "verified_pct": _pct(verified, applicable),
        "by_status": by_status,
    }


SCHEMA_V2 = "ac-checklist/2"
STATUSES_V2 = (
    "NOT STARTED",
    "READY",
    "IN PROGRESS",
    "IMPLEMENTED",
    "AWAITING REVIEW",
    "REVISION REQUIRED",
    "AWAITING VERIFICATION",
    "VERIFIED",
    "BLOCKED",
    "DEFERRED BY OWNER",
    "ACCEPTED RISK",
    "NOT APPLICABLE",
)
_IMPLEMENTED_V2 = ("IMPLEMENTED", "AWAITING REVIEW", "AWAITING VERIFICATION", "VERIFIED")
GROUP_KEYS = ("programme", "stage")


def _metrics_v2(rows):
    by_status = {s: 0 for s in STATUSES_V2}
    for row in rows:
        by_status[row["status"]] += 1
    total = len(rows)
    not_applicable = by_status["NOT APPLICABLE"]
    applicable = total - not_applicable
    implemented = sum(by_status[s] for s in _IMPLEMENTED_V2)
    verified = by_status["VERIFIED"]
    return {
        "schema": SCHEMA_V2,
        "total": total,
        "applicable": applicable,
        "not_applicable": not_applicable,
        "implemented": implemented,
        "verified": verified,
        "outstanding": applicable - verified,
        "blocked": by_status["BLOCKED"],
        "awaiting_review": by_status["AWAITING REVIEW"],
        "awaiting_verification": by_status["AWAITING VERIFICATION"],
        "revision_required": by_status["REVISION REQUIRED"],
        "deferred_by_owner": by_status["DEFERRED BY OWNER"],
        "accepted_risk": by_status["ACCEPTED RISK"],
        "implementation_pct": _pct_v2(implemented, applicable),
        "verified_pct": _pct_v2(verified, applicable),
        "by_status": by_status,
    }


def compute_v2(doc, by=None):
    if by is not None and by not in GROUP_KEYS:
        raise ValueError("--by must be one of: %s" % ", ".join(GROUP_KEYS))
    if not isinstance(doc, dict) or doc.get("schema") != SCHEMA_V2:
        raise ValueError('object input must have "schema": "%s"' % SCHEMA_V2)
    reqs = doc.get("requirements")
    if not isinstance(reqs, list):
        raise ValueError("requirements must be an array")
    seen = set()
    for index, item in enumerate(reqs):
        if not isinstance(item, dict):
            raise ValueError("item at index %d is not an object" % index)
        rid = item.get("id")
        if not isinstance(rid, str):
            raise ValueError("item at index %d has missing or non-string id" % index)
        if rid in seen:
            raise ValueError("duplicate id: %s" % (rid,))
        seen.add(rid)
        status = item.get("status")
        if not isinstance(status, str) or status not in STATUSES_V2:
            raise ValueError("item %s has missing or unknown status: %r" % (rid, status))
        if by is not None and not isinstance(item.get(by), str):
            raise ValueError("item %s has missing or non-string %s" % (rid, by))
        if by is not None and (item[by] == "" or item[by] != item[by].strip()):
            raise ValueError("item %s has empty or whitespace-padded %s: %r" % (rid, by, item[by]))
    result = _metrics_v2(reqs)
    if by is not None:
        groups = {}
        for row in reqs:
            groups.setdefault(row[by], []).append(row)
        result["groups"] = {k: _metrics_v2(groups[k]) for k in sorted(groups)}
    return result


def _no_dup_pairs(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise ValueError("duplicate key %r in object" % (k,))
        out[k] = v
    return out


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    usage = "error: usage: checklist_progress.py FILE [--by programme|stage]"
    args = list(argv)
    by = None
    if "--by" in args:
        i = args.index("--by")
        if i + 1 >= len(args):
            print("error: --by requires a value (programme or stage)", file=sys.stderr)
            return 2
        by = args[i + 1]
        del args[i:i + 2]
        if by not in GROUP_KEYS:
            print("error: --by must be one of: %s" % ", ".join(GROUP_KEYS), file=sys.stderr)
            return 2
    if len(args) != 1:
        print(usage, file=sys.stderr)
        return 2
    try:
        with open(args[0], encoding="utf-8") as f:
            text = f.read()
        data = json.loads(text)
        if isinstance(data, list):
            if by is not None:
                raise ValueError("--by needs ac-checklist/2 input; legacy array input has no %s" % by)
            result = compute(data)
        elif isinstance(data, dict):
            data = json.loads(text, object_pairs_hook=_no_dup_pairs)
            result = compute_v2(data, by)
        else:
            raise ValueError("input must be a JSON array or an ac-checklist/2 object")
    except RecursionError:
        print("error: input is nested too deeply", file=sys.stderr)
        return 2
    except (OSError, ValueError) as e:  # JSONDecodeError is a ValueError
        print("error: %s" % " ".join(str(e).split()), file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
