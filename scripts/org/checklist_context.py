"""Read the whole programme checklist locally and print a compact, read-only view."""
import argparse
from collections import Counter
import json
from pathlib import Path

CHECKLIST = Path(__file__).resolve().parents[2] / "docs/org/checklist/programme-checklist.json"


def render(data, selectors=(), detail=False):
    rows = data["requirements"]
    by_id = {r["id"]: r for r in rows}
    counts = Counter(r["status"] for r in rows)
    lines = [f'{data["last_reconciliation"]} {data["updated_at"]} | ' +
             " | ".join(f"{key}: {value}" for key, value in sorted(counts.items()))]
    if selectors:
        selected = set()
        for key in selectors:
            matches = {r["id"] for r in rows if key in (r["id"], r["agent"])}
            if not matches:
                raise ValueError(f"Unknown requirement or agent: {key}")
            selected.update(matches)
    else:
        selected = {r["id"] for r in rows
                    if r["status"] not in ("VERIFIED", "NOT STARTED") or r["blocker"]}
        lines.append("Active or blocked only. Pass requirement or agent IDs for other rows.")
    for row in rows:
        if row["id"] not in selected:
            continue
        if detail:
            lines.append(json.dumps(row, ensure_ascii=False))
            continue
        lines.append(" | ".join(str(row[k]) for k in ("id", "status", "agent", "title")))
        if row["depends_on"]:
            lines.append("  requires " + ", ".join(
                f'{key}={by_id.get(key, {}).get("status", "UNKNOWN")}'
                for key in row["depends_on"]))
        if row["blocker"]:
            lines.append("  blocker: " + row["blocker"])
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ids", nargs="*", help="exact requirement or agent IDs")
    parser.add_argument("--detail", action="store_true", help="include evidence and history")
    args = parser.parse_args()
    if args.detail and not args.ids:
        parser.error("--detail requires IDs")
    try:
        print(render(json.loads(CHECKLIST.read_text(encoding="utf-8")), args.ids, args.detail))
    except (OSError, ValueError, KeyError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
