#!/usr/bin/env python3
"""Post-deploy smoke check (B161-05): one command, one-line reasons, exit 1 on any failure.

    python3 -I scripts/ops/smoke.py --base-url http://localhost:9000 [--storefront-url http://localhost:8000]

Steps: /health, /ready (deep health), admin login and GET /admin/ac/monitoring
(auth works and the admin API answers), GET /store/ac/storefront-config with the
publishable key, then a guest TEST checkout up to the Stripe payment page:
cart, one line, NL address, shipping method, POST /store/ac/checkout/:id/start,
and the order status page must answer `pending`. Cleanup: the Stripe Checkout
session is expired through the Stripe API (needs a TEST key).

Limits, stated plainly: Stripe Checkout is a hosted page, so this script does not
type a card; it cannot prove "paid". After the owner pays with 4242 4242 4242 4242,
`--order-ref REF --order-token TOKEN` polls the status page until `paid`.
Live keys are refused. Settings come from flags or env (flag wins):
  SMOKE_BASE_URL, SMOKE_PUBLISHABLE_KEY, SMOKE_ADMIN_EMAIL, SMOKE_ADMIN_PASSWORD,
  STRIPE_TEST_SECRET_KEY (cleanup only), SMOKE_VARIANT_ID (default: first variant),
  SMOKE_STOREFRONT_URL (optional, checks the home page), SMOKE_STRIPE_API (tests only).
Standard library only; secrets are never printed.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ADDRESS = {
    "first_name": "Smoke", "last_name": "Test", "address_1": "Teststraat 1",
    "postal_code": "1011 AB", "city": "Amsterdam", "country_code": "nl",
}
EMAIL = "smoke.test@example.com"
SESSION_ID = re.compile(r"cs_test_[A-Za-z0-9]+")


class Fail(Exception):
    pass


class Http:
    def __init__(self, base: str, timeout: float = 20.0):
        self.base, self.timeout = base.rstrip("/"), timeout

    def call(self, method, path, body=None, headers=None, url=None, form=False):
        data = None
        h = dict(headers or {})
        if body is not None:
            if form:
                data = urllib.parse.urlencode(body).encode()
                h["content-type"] = "application/x-www-form-urlencoded"
            else:
                data = json.dumps(body).encode()
                h["content-type"] = "application/json"
        req = urllib.request.Request(url or self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                status, raw = r.status, r.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise Fail(f"{method} {path or url} unreachable: {type(e).__name__}")
        try:
            return status, json.loads(raw) if raw else {}
        except ValueError:
            return status, {}


def expect(status, want, what):
    if status != want:
        raise Fail(f"{what}: HTTP {status}, expected {want}")


def run(a) -> list[tuple[str, bool, str]]:
    results: list[tuple[str, bool, str]] = []
    http = Http(a.base_url)
    pk = {"x-publishable-api-key": a.publishable_key or ""}
    ctx: dict = {}

    def step(name, fn):
        t0 = time.monotonic()
        try:
            detail = fn() or ""
            results.append((name, True, f"{detail} ({time.monotonic() - t0:.1f}s)".strip()))
        except Fail as e:
            results.append((name, False, str(e)))
            return False
        return True

    def health():
        s, _ = http.call("GET", "/health")
        expect(s, 200, "GET /health")

    def ready():
        s, body = http.call("GET", "/ready")
        if s != 200:
            bad = [k for k, v in (body.get("checks") or {}).items() if v not in (True, "ok")] if isinstance(body, dict) else []
            raise Fail(f"GET /ready: HTTP {s} failing={','.join(bad) or 'unknown'}")

    def admin():
        if not (a.admin_email and a.admin_password):
            raise Fail("admin login skipped: set SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD")
        s, body = http.call("POST", "/auth/user/emailpass", {"email": a.admin_email, "password": a.admin_password})
        expect(s, 200, "admin login")
        token = body.get("token")
        if not token:
            raise Fail("admin login: no token in answer")
        s, _ = http.call("GET", "/admin/ac/monitoring", headers={"authorization": f"Bearer {token}"})
        expect(s, 200, "GET /admin/ac/monitoring")

    def config():
        if not a.publishable_key:
            raise Fail("storefront-config skipped: set SMOKE_PUBLISHABLE_KEY")
        s, body = http.call("GET", "/store/ac/storefront-config", headers=pk)
        expect(s, 200, "GET /store/ac/storefront-config")
        if "storefront_config" not in body:
            raise Fail("storefront-config: answer has no storefront_config")

    def storefront():
        s, _ = Http(a.storefront_url).call("GET", "/")
        if s >= 400:
            raise Fail(f"storefront home: HTTP {s}")

    def cart():
        s, regions = http.call("GET", "/store/regions", headers=pk)
        expect(s, 200, "GET /store/regions")
        nl = [r for r in regions.get("regions", []) if any(c.get("iso_2") == "nl" for c in r.get("countries", []))]
        if not nl:
            raise Fail("no region with country nl")
        variant = a.variant_id
        if not variant:
            s, prods = http.call("GET", f"/store/products?region_id={nl[0]['id']}&limit=1", headers=pk)
            expect(s, 200, "GET /store/products")
            vs = (prods.get("products") or [{}])[0].get("variants") or []
            if not vs:
                raise Fail("no purchasable variant found (set SMOKE_VARIANT_ID)")
            variant = vs[0]["id"]
        s, c = http.call("POST", "/store/carts", {"region_id": nl[0]["id"]}, pk)
        expect(s, 200, "create cart")
        ctx["cart"] = c["cart"]["id"]
        cid = ctx["cart"]
        s, _ = http.call("POST", f"/store/carts/{cid}/line-items", {"variant_id": variant, "quantity": 1}, pk)
        expect(s, 200, "add line item")
        s, _ = http.call("POST", f"/store/carts/{cid}", {"email": EMAIL, "shipping_address": ADDRESS, "billing_address": ADDRESS}, pk)
        expect(s, 200, "set address")
        s, opts = http.call("GET", f"/store/shipping-options?cart_id={cid}", headers=pk)
        expect(s, 200, "shipping options")
        options = opts.get("shipping_options") or []
        if not options:
            raise Fail("no shipping option for the NL address")
        s, _ = http.call("POST", f"/store/carts/{cid}/shipping-methods", {"option_id": options[0]["id"]}, pk)
        expect(s, 200, "set shipping method")

    def start():
        s, body = http.call("POST", f"/store/ac/checkout/{ctx['cart']}/start", headers=pk)
        if s != 200:
            raise Fail(f"checkout start: HTTP {s} code={body.get('code', '?')}")
        ctx.update(order_ref=body.get("order_ref"), token=body.get("access_token"), url=body.get("checkout_url", ""))
        if not (ctx["order_ref"] and ctx["token"] and ctx["url"].startswith("https://")):
            raise Fail("checkout start: answer lacks order_ref, access_token or https checkout_url")
        if a.print_order:
            print(f"order_ref={ctx['order_ref']} order_token={ctx['token']} (test order)")
        m = SESSION_ID.search(ctx["url"])
        ctx["session"] = m.group(0) if m else None
        if not ctx["session"]:
            raise Fail("checkout_url is not a Stripe TEST session (cs_test_...); refusing to go on")

    def status_pending():
        s, body = http.call("GET", f"/store/ac/orders/{ctx['order_ref']}/status", headers={**pk, "x-ac-order-token": ctx["token"]})
        expect(s, 200, "order status page")
        if body.get("state") != "pending":
            raise Fail(f"order status state={body.get('state')!r}, expected 'pending' before payment")

    def cleanup():
        key = a.stripe_key
        if not ctx.get("session"):
            return "nothing to expire"
        if not key:
            raise Fail(f"cleanup skipped: no STRIPE_TEST_SECRET_KEY; expire {ctx['session']} by hand (it lapses in 24 h)")
        if not key.startswith("sk_test_"):
            raise Fail("cleanup refused: STRIPE_TEST_SECRET_KEY is not a sk_test_ key")
        s, _ = Http(os.environ.get("SMOKE_STRIPE_API", "https://api.stripe.com")).call(
            "POST", f"/v1/checkout/sessions/{ctx['session']}/expire", {}, {"authorization": f"Bearer {key}"}, form=True)
        expect(s, 200, "expire Stripe session")
        return f"expired {ctx['session']}"

    def wait_paid():
        deadline = time.monotonic() + a.wait
        state = None
        while time.monotonic() < deadline:
            s, body = http.call("GET", f"/store/ac/orders/{a.order_ref}/status", headers={**pk, "x-ac-order-token": a.order_token or ""})
            state = body.get("state") if s == 200 else f"HTTP {s}"
            if state == "paid":
                return "state=paid"
            time.sleep(3)
        raise Fail(f"order {a.order_ref} state={state!r} after {a.wait}s, expected 'paid'")

    if a.order_ref:
        step("order_paid", wait_paid)
        return results
    step("health", health)
    step("ready", ready)
    step("admin_auth", admin)
    step("storefront_config", config)
    if a.storefront_url:
        step("storefront_home", storefront)
    ok = step("cart", cart) and step("checkout_start", start)
    if ok:
        step("order_status_pending", status_pending)
    if ctx.get("session"):
        step("cleanup", cleanup)
    return results


def main(argv=None) -> int:
    env = os.environ.get
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--base-url", default=env("SMOKE_BASE_URL"))
    p.add_argument("--publishable-key", default=env("SMOKE_PUBLISHABLE_KEY"))
    p.add_argument("--admin-email", default=env("SMOKE_ADMIN_EMAIL"))
    p.add_argument("--admin-password", default=env("SMOKE_ADMIN_PASSWORD"))
    p.add_argument("--stripe-key", default=env("STRIPE_TEST_SECRET_KEY"))
    p.add_argument("--variant-id", default=env("SMOKE_VARIANT_ID"))
    p.add_argument("--storefront-url", default=env("SMOKE_STOREFRONT_URL"))
    p.add_argument("--print-order", action="store_true", help="print order_ref and token of the test order (for --order-ref)")
    p.add_argument("--order-ref")
    p.add_argument("--order-token")
    p.add_argument("--wait", type=int, default=120)
    a = p.parse_args(argv)
    if not a.base_url:
        print("FAIL base-url: set --base-url or SMOKE_BASE_URL")
        return 2
    if a.stripe_key and a.stripe_key.startswith(("sk_live_", "rk_live_")):
        print("FAIL stripe key is a LIVE key; refusing to run")
        return 2
    results = run(a)
    for name, ok, detail in results:
        print(f"{'PASS' if ok else 'FAIL'} {name} {detail}".rstrip())
    failed = [n for n, ok, _ in results if not ok]
    print("SMOKE " + ("OK" if not failed else "FAILED: " + ",".join(failed)))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
