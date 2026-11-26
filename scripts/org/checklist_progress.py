#!/usr/bin/env python3
"""Compute checklist progress metrics from a JSON array of {id, status} items."""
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


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 1:
        print("error: usage: checklist_progress.py FILE", file=sys.stderr)
        return 2
    try:
        with open(argv[0], encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, list):
            raise ValueError("input must be a JSON array")
        result = compute(data)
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
