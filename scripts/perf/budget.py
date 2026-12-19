#!/usr/bin/env python3
"""Storefront JS/CSS budget check (B161-06). Stdlib only, no browser, no CI.

Usage: python3 scripts/perf/budget.py [--build] [--json]
Reads apps/storefront/.next after `next build` (--build runs it) and sums the
gzip size of the client JS and CSS each route loads: the root main files plus
the chunks named in the route's page_client-reference-manifest.js. Budgets live
in scripts/perf/budgets.json (gzip KB). Exit 1 when a route is over budget.
LCP and CLS need a real browser: see docs/engineering/performance-budget.md.
"""
import gzip, json, re, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SF = ROOT / "apps" / "storefront"
NEXT = SF / ".next"
ROUTES = {  # label -> app dir under .next/server/app
    "home": "[locale]",
    "product": "[locale]/products/[handle]",
    "cart": "[locale]/cart",
    "checkout": "[locale]/checkout",
}


def gz(path: Path) -> int:
    return len(gzip.compress(path.read_bytes(), 6)) if path.is_file() else 0


def route_files(app_dir: str) -> set[str]:
    manifest = NEXT / "server" / "app" / app_dir / "page_client-reference-manifest.js"
    files = set(json.loads((NEXT / "build-manifest.json").read_text())["rootMainFiles"])
    if manifest.is_file():
        files |= set(re.findall(r'p2\+"([^"]+\.(?:js|css))"', manifest.read_text()))
        files = {f if f.startswith("static/") else "static/chunks/" + f for f in files}
    return files


def main() -> int:
    if "--build" in sys.argv:
        subprocess.run(["npx", "next", "build"], cwd=SF, check=True)
    if not (NEXT / "build-manifest.json").is_file():
        print("no build: run with --build", file=sys.stderr)
        return 2
    budgets = json.loads((Path(__file__).parent / "budgets.json").read_text())
    out, bad = {}, []
    for label, app_dir in ROUTES.items():
        files = route_files(app_dir)
        js = sum(gz(NEXT / f) for f in files if f.endswith(".js"))
        css = sum(gz(NEXT / f) for f in files if f.endswith(".css"))
        b = budgets[label]
        out[label] = {"js_gzip_kb": round(js / 1024, 1), "css_gzip_kb": round(css / 1024, 1), "budget_js_kb": b["js_gzip_kb"], "budget_css_kb": b["css_gzip_kb"]}
        if js / 1024 > b["js_gzip_kb"] or css / 1024 > b["css_gzip_kb"]:
            bad.append(label)
    if "--json" in sys.argv:
        print(json.dumps(out, indent=1))
    else:
        for k, v in out.items():
            print(f"{k:9} js {v['js_gzip_kb']:6.1f}/{v['budget_js_kb']} KB  css {v['css_gzip_kb']:5.1f}/{v['budget_css_kb']} KB")
    if bad:
        print("OVER BUDGET: " + ", ".join(bad))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
