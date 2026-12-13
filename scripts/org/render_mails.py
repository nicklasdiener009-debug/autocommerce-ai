#!/usr/bin/env python3
"""Render every customer mail template (nl, de) to HTML files plus an index.

Nothing is sent. Usage: python3 scripts/org/render_mails.py [OUT_DIR]
(default /tmp/ac-mail-preview). Needs `pnpm install` (ts-node). Exit 1 if a
template fails to render or any output is empty. B138-03b.
"""
import html
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "apps" / "backend"


def load_mails() -> list:
    out = subprocess.run(
        ["pnpm", "exec", "ts-node", "--transpile-only", "-O",
         '{"module":"commonjs"}', "src/lib/email-preview/cli.ts"],
        cwd=BACKEND, capture_output=True, text=True, check=True,
    ).stdout
    return json.loads(out)


def write_preview(mails: list, out_dir: Path) -> list:
    """Write one HTML file per mail and index.html; return the file names."""
    out_dir.mkdir(parents=True, exist_ok=True)
    names, rows = [], []
    for m in mails:
        if not (m.get("subject") and m.get("html") and m.get("text")):
            raise ValueError(f"empty render: {m.get('id')} {m.get('locale')}")
        name = re.sub(r"[^A-Za-z0-9_-]", "_", f"{m['id']}.{m['locale']}") + ".html"
        (out_dir / name).write_text(m["html"], encoding="utf-8")
        names.append(name)
        rows.append(
            f'<li><a href="{html.escape(name)}">{html.escape(m["id"])}</a> '
            f'{html.escape(m["locale"])}: {html.escape(m["subject"])}</li>'
        )
    (out_dir / "index.html").write_text(
        "<!doctype html><meta charset=utf-8><title>Mail preview</title>"
        f"<h1>Mail preview ({len(names)})</h1><ul>{''.join(rows)}</ul>",
        encoding="utf-8",
    )
    return names


def main(argv: list) -> int:
    out_dir = Path(argv[1]) if len(argv) > 1 else Path("/tmp/ac-mail-preview")
    names = write_preview(load_mails(), out_dir)
    print(f"rendered {len(names)} mails to {out_dir}/index.html")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
