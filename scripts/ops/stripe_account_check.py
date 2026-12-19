#!/usr/bin/env python3
"""Read-only Stripe account readiness check (B174-04). Stdlib only.

Reports what is missing in the owner's Stripe account before launch. It only
issues GET requests (account, payment method configurations, webhook endpoints),
never writes, never prints a key or a webhook secret.

  STRIPE_CHECK_KEY=rk_test_... python3 -I scripts/ops/stripe_account_check.py \\
      --backend-url https://api.example.com [--methods card,ideal,sepa_debit] [--json out.json]

Key: a RESTRICTED key (rk_test_ / rk_live_) with read-only permissions on Account,
PaymentMethodConfiguration and WebhookEndpoint, in env STRIPE_CHECK_KEY (never a flag).
A secret key (sk_) is refused: use a restricted one. A live key is refused unless --live.
Rows: OK, MISSING (fix before launch), MANUAL (the API does not expose it: tick it in
the Dashboard; see docs/operations/stripe-setup.md), UNKNOWN (the key lacks the permission).
Exit 0 no MISSING, 1 any MISSING, 2 usage or refused key.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
API_BASE = os.environ.get("STRIPE_CHECK_API_BASE", "https://api.stripe.com")
KEY_ENV = "STRIPE_CHECK_KEY"
DEFAULT_METHODS = ("card", "ideal", "sepa_debit")  # as the storefront offers them; see stripe-setup.md
GUARD_FILE = HERE.parents[1] / "apps/backend/src/api/guards/stripe-webhook.ts"
PLACEHOLDER = re.compile(r"^\s*$")


class Refused(Exception):
    pass


def webhook_path(guard: Path = GUARD_FILE) -> str:
    m = re.search(r"STRIPE_WEBHOOK_PATH\s*=\s*[\"']([^\"']+)[\"']", guard.read_text(encoding="utf-8"))
    if not m:
        raise Refused("STRIPE_WEBHOOK_PATH not found in the webhook guard")
    return m.group(1)


def check_key(key: str, live_ok: bool) -> str:
    if key.startswith("sk_"):
        raise Refused("a secret key (sk_) is refused: create a restricted key (rk_) with read permissions only")
    m = re.match(r"^rk_(test|live)_", key)
    if not m:
        raise Refused("key must be a restricted key (rk_test_ or rk_live_)")
    if m.group(1) == "live" and not live_ok:
        raise Refused("live key refused without --live")
    return m.group(1)


class Stripe:
    def __init__(self, key: str, base: str = API_BASE):
        self.key, self.base = key, base.rstrip("/")

    def get(self, path: str, **params):
        """GET only. Returns (status, json). 403 -> permission missing."""
        q = ("?" + urllib.parse.urlencode(params)) if params else ""
        req = urllib.request.Request(self.base + path + q, method="GET",
                                     headers={"Authorization": "Bearer " + self.key, "Stripe-Version": "2025-01-27.acacia"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            try:
                body = json.loads(e.read() or b"{}")
            except ValueError:
                body = {}
            return e.code, body


def run_checks(api: Stripe, mode: str, backend_url: str | None, methods: tuple[str, ...]) -> list[dict]:
    rows: list[dict] = []

    def add(name, status, detail, fix=""):
        rows.append({"check": name, "status": status, "detail": detail, "fix": fix})

    add("key_mode", "OK", f"restricted {mode} key")

    code, acct = api.get("/v1/account")
    if code == 200:
        s = acct.get("settings", {}) or {}
        add("charges_enabled", "OK" if acct.get("charges_enabled") else "MISSING",
            f"charges_enabled={acct.get('charges_enabled')}", "finish Stripe onboarding (identity, bank account)")
        add("payouts_enabled", "OK" if acct.get("payouts_enabled") else "MISSING",
            f"payouts_enabled={acct.get('payouts_enabled')}", "add a payout bank account in the Dashboard")
        due = (acct.get("requirements") or {}).get("currently_due") or []
        add("requirements_due", "OK" if not due else "MISSING", f"{len(due)} item(s) currently due", "Dashboard > Settings > Business")
        sd = (s.get("payments") or {}).get("statement_descriptor")
        add("statement_descriptor", "OK" if sd and not PLACEHOLDER.match(sd) else "MISSING",
            "set" if sd else "empty", "Settings > Business > Public details: statement descriptor")
        b = s.get("branding") or {}
        add("branding", "OK" if (b.get("logo") or b.get("icon")) and b.get("primary_color") else "MISSING",
            f"logo_or_icon={bool(b.get('logo') or b.get('icon'))} primary_color={bool(b.get('primary_color'))}",
            "Settings > Branding: upload logo and colour")
        sch = ((s.get("payouts") or {}).get("schedule")) or {}
        add("payout_schedule", "OK" if sch.get("interval") else "MISSING",
            f"interval={sch.get('interval')} delay_days={sch.get('delay_days')}", "Settings > Payouts: choose a schedule (owner decision)")
        add("country_currency", "OK" if acct.get("default_currency") == "eur" else "MISSING",
            f"country={acct.get('country')} default_currency={acct.get('default_currency')}", "storefront sells in EUR")
    else:
        add("account", "UNKNOWN", f"HTTP {code}: add Account read permission to the restricted key")

    code, cfgs = api.get("/v1/payment_method_configurations")
    if code == 200:
        listed = cfgs.get("data") or []
        cfg = next((c for c in listed if c.get("is_default")), listed[0] if listed else {})
        for m in methods:
            v = cfg.get(m) or {}
            on = (v.get("display_preference") or {}).get("value") == "on" and v.get("available") is True
            add(f"payment_method_{m}", "OK" if on else "MISSING",
                f"display={((v.get('display_preference') or {}).get('value'))} available={v.get('available')}",
                f"Dashboard > Settings > Payment methods: turn on {m} for the default configuration")
    else:
        add("payment_methods", "UNKNOWN", f"HTTP {code}: add PaymentMethodConfiguration read permission")

    code, eps = api.get("/v1/webhook_endpoints", limit=100)
    if code == 200:
        want = backend_url.rstrip("/") + webhook_path() if backend_url else None
        hit = [e for e in eps.get("data") or [] if want and e.get("url", "").rstrip("/").startswith(want)] if want else []
        if not backend_url:
            add("webhook_endpoint", "UNKNOWN", "pass --backend-url to check the endpoint")
        else:
            add("webhook_endpoint", "OK" if hit and hit[0].get("status") == "enabled" else "MISSING",
                f"{len(hit)} endpoint(s) for {want}", "python3 scripts/ops/stripe_webhook_setup.py --backend-url ... --apply")
            required = {"refund.failed", "charge.refund.updated"}
            subscribed = set(hit[0].get("enabled_events") or []) if hit else set()
            star = "*" in subscribed
            miss = sorted(required - subscribed) if not star else []
            add("webhook_events", "OK" if hit and not miss else "MISSING",
                "missing: " + ",".join(miss) if miss else "refund.failed and charge.refund.updated subscribed",
                "re-run stripe_webhook_setup.py --apply")
    else:
        add("webhook_endpoint", "UNKNOWN", f"HTTP {code}: add WebhookEndpoint read permission")

    for name, how in (
        ("radar_defaults", "Dashboard > Radar > Rules: keep the default block rules on (not readable via API)"),
        ("api_version_pinned", "Developers > Workbench: note the account API version (not readable with a restricted key)"),
        ("tax_and_invoices", "owner/accountant decision, see docs/operations/vat-oss.md"),
    ):
        add(name, "MANUAL", how)
    return rows


def render(rows: list[dict]) -> str:
    w = max(len(r["check"]) for r in rows)
    out = []
    for r in rows:
        line = f"{r['status']:<8} {r['check']:<{w}}  {r['detail']}"
        if r["status"] in ("MISSING", "UNKNOWN", "MANUAL") and r["fix"]:
            line += f"\n{'':<{w + 10}}fix: {r['fix']}"
        out.append(line)
    return "\n".join(out)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--backend-url")
    ap.add_argument("--methods", default=",".join(DEFAULT_METHODS))
    ap.add_argument("--live", action="store_true", help="allow a live restricted key (read-only anyway)")
    ap.add_argument("--json", type=Path)
    a = ap.parse_args(argv)
    key = os.environ.get(KEY_ENV, "")
    if not key:
        print(f"usage: set {KEY_ENV} to a restricted read-only key", file=sys.stderr)
        return 2
    try:
        mode = check_key(key, a.live)
    except Refused as e:
        print(f"REFUSED: {e}", file=sys.stderr)
        return 2
    rows = run_checks(Stripe(key), mode, a.backend_url, tuple(m for m in a.methods.split(",") if m))
    print(render(rows))
    if a.json:
        a.json.write_text(json.dumps({"mode": mode, "checks": rows}, indent=2) + "\n", encoding="utf-8")
    return 1 if any(r["status"] == "MISSING" for r in rows) else 0


if __name__ == "__main__":
    sys.exit(main())
