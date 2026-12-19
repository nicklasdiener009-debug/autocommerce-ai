#!/usr/bin/env python3
"""Staging smoke check against a base URL (B179-01). Stdlib only.

Usage: smoke.py --backend URL --storefront URL --key pk_... [--region-id ID]
                [--expect-indexing] [--no-cart]
One command, no deploy, no payment: it reads health, products, store config,
legal pages, security headers, robots and sitemap, and creates one empty cart
(skip with --no-cart). The checks parse responses with the pure functions
below, which scripts/tests/test_smoke.py covers with fixtures.
Exit 0 when every check passes, 1 otherwise. Docs: docs/operations/smoke-check.md
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request

LEGAL_PAGES = ["terms", "privacy", "imprint", "withdrawal", "withdrawal-form", "shipping", "cookies"]


def check_health(status: int, body: str) -> str | None:
    return None if status == 200 and body.strip() == "OK" else f"health status={status}"


def check_ready(status: int, body: str) -> str | None:
    try:
        data = json.loads(body)
    except ValueError:
        return "ready: not JSON"
    if status != 200 or data.get("ready") is not True:
        return f"ready status={status} ready={data.get('ready')}"
    bad = {k: v for k, v in (data.get("checks") or {}).items() if v not in ("ok", "skipped")}
    return f"ready checks not ok: {bad}" if bad else None


def check_products(status: int, body: str) -> str | None:
    try:
        products = json.loads(body).get("products")
    except ValueError:
        return "products: not JSON"
    if status != 200 or not isinstance(products, list):
        return f"products status={status}"
    return None if products else "products list is empty"


def check_cart(status: int, body: str) -> str | None:
    try:
        cart = json.loads(body).get("cart") or {}
    except ValueError:
        return "cart: not JSON"
    return None if status == 200 and cart.get("id") else f"cart create status={status}"


def check_store_config(status: int, body: str) -> str | None:
    try:
        cfg = json.loads(body).get("storefront_config")
    except ValueError:
        return "store config: not JSON"
    return None if status == 200 and isinstance(cfg, dict) and cfg else f"store config status={status}"


def check_hsts(headers: dict[str, str]) -> str | None:
    """HSTS is optional over plain HTTP, but never with includeSubDomains (owner decision)."""
    value = {k.lower(): v for k, v in headers.items()}.get("strict-transport-security")
    if value is None:
        return None
    return "HSTS has includeSubDomains" if "includesubdomains" in value.lower() else None


def check_robots(status: int, body: str, expect_indexing: bool) -> str | None:
    if status != 200:
        return f"robots status={status}"
    lines = [ln.strip().lower().replace(" ", "") for ln in body.splitlines()]
    blocked = "disallow:/" in lines
    if expect_indexing:
        return "robots still blocks everything" if blocked else None
    return None if blocked else "robots does not block everything (indexing switch must be off)"


def check_sitemap(status: int, body: str, expect_indexing: bool) -> str | None:
    if status != 200:
        return f"sitemap status={status}"
    has_urls = "<loc>" in body
    if expect_indexing:
        return None if has_urls else "sitemap is empty"
    return "sitemap lists URLs (indexing switch must be off)" if has_urls else None


def http(method: str, url: str, headers: dict[str, str] | None = None, data: bytes | None = None):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.read().decode("utf-8", "replace"), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace"), dict(e.headers)
    except Exception as e:  # network failure: report as status 0
        return 0, str(e), {}


def run(a: argparse.Namespace) -> list[tuple[str, str | None]]:
    be, sf = a.backend.rstrip("/"), a.storefront.rstrip("/")
    key = {"x-publishable-api-key": a.key}
    out: list[tuple[str, str | None]] = []
    s, b, _ = http("GET", f"{be}/health")
    out.append(("backend /health", check_health(s, b)))
    s, b, _ = http("GET", f"{be}/ready")
    out.append(("backend /ready", check_ready(s, b)))
    s, b, _ = http("GET", f"{be}/store/products?limit=1", key)
    out.append(("store products list", check_products(s, b)))
    s, b, _ = http("GET", f"{be}/store/ac/storefront-config", key)
    out.append(("checkout/storefront config", check_store_config(s, b)))
    if a.no_cart:
        out.append(("cart create (skipped)", None))
    else:
        region = a.region_id
        if not region:
            s, b, _ = http("GET", f"{be}/store/regions", key)
            try:
                region = json.loads(b)["regions"][0]["id"]
            except (ValueError, KeyError, IndexError):
                region = ""
        body = json.dumps({"region_id": region}).encode()
        s, b, _ = http("POST", f"{be}/store/carts", {**key, "content-type": "application/json"}, body)
        out.append(("cart create", check_cart(s, b) if region else "no region id"))
    for page in LEGAL_PAGES:
        s, _, _ = http("GET", f"{sf}/nl/legal/{page}")
        out.append((f"legal /nl/legal/{page}", None if s == 200 else f"status={s}"))
    s, _, h = http("GET", f"{sf}/nl")
    out.append(("storefront /nl", None if s == 200 else f"status={s}"))
    out.append(("HSTS without includeSubDomains", check_hsts(h)))
    s, b, _ = http("GET", f"{sf}/robots.txt")
    out.append(("robots.txt", check_robots(s, b, a.expect_indexing)))
    s, b, _ = http("GET", f"{sf}/sitemap.xml")
    out.append(("sitemap.xml", check_sitemap(s, b, a.expect_indexing)))
    return out


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--backend", required=True)
    ap.add_argument("--storefront", required=True)
    ap.add_argument("--key", required=True, help="publishable key (public by design)")
    ap.add_argument("--region-id", default="")
    ap.add_argument("--expect-indexing", action="store_true")
    ap.add_argument("--no-cart", action="store_true")
    results = run(ap.parse_args(argv))
    failed = 0
    for name, err in results:
        print(("PASS  " if err is None else "FAIL  ") + name + ("" if err is None else f": {err}"))
        failed += err is not None
    print(f"RESULT: {len(results) - failed} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
