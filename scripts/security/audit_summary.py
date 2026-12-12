#!/usr/bin/env python3
"""Summarise `pnpm audit --json` output as a Markdown table (AG-015-03b).

Usage:
    pnpm audit --json > audit.json
    python3 scripts/security/audit_summary.py audit.json [--fail-on high]

Prints one row per advisory (severity, package, vulnerable range, first
dependency path, title) and exits 1 when any advisory is at or above
--fail-on (default: high). Standard library only; reads a local file and
never touches the network. The input is untrusted data: only known fields are
read and every cell is escaped for Markdown tables.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SEVERITIES = ["info", "low", "moderate", "high", "critical"]


def rank(severity: str) -> int:
    return SEVERITIES.index(severity) if severity in SEVERITIES else len(SEVERITIES)


def cell(value: object) -> str:
    text = str(value if value is not None else "")
    text = " ".join(text.split())
    return text.replace("|", "\\|")[:200]


def advisories(report: dict) -> list[dict]:
    raw = report.get("advisories") or {}
    if not isinstance(raw, dict):
        return []
    rows = []
    for adv in raw.values():
        if not isinstance(adv, dict):
            continue
        findings = adv.get("findings") or []
        paths = findings[0].get("paths", []) if findings and isinstance(findings[0], dict) else []
        rows.append(
            {
                "severity": str(adv.get("severity", "unknown")),
                "module": adv.get("module_name", ""),
                "range": adv.get("vulnerable_versions", ""),
                "path": paths[0] if paths else "",
                "title": adv.get("title", ""),
            }
        )
    rows.sort(key=lambda r: (-rank(r["severity"]), str(r["module"])))
    return rows


def render(rows: list[dict]) -> str:
    lines = [
        "| Severity | Package | Vulnerable | Path | Title |",
        "|---|---|---|---|---|",
    ]
    for r in rows:
        lines.append(
            "| " + " | ".join(cell(r[k]) for k in ("severity", "module", "range", "path", "title")) + " |"
        )
    if not rows:
        lines.append("| none | | | | |")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("report", type=Path)
    parser.add_argument("--fail-on", choices=SEVERITIES, default="high")
    args = parser.parse_args(argv)
    try:
        report = json.loads(args.report.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"audit_summary: cannot read report: {exc.__class__.__name__}", file=sys.stderr)
        return 2
    if not isinstance(report, dict):
        print("audit_summary: report is not a JSON object", file=sys.stderr)
        return 2
    rows = advisories(report)
    print(render(rows))
    threshold = rank(args.fail_on)
    return 1 if any(rank(r["severity"]) >= threshold and r["severity"] in SEVERITIES for r in rows) else 0


if __name__ == "__main__":
    sys.exit(main())
