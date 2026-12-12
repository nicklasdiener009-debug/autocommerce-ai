#!/usr/bin/env python3
"""Rehearse the order lifecycle on the private Docker staging stack (B111-04, F-04).

STAGING ONLY, no Stripe. Creates one paid order with the staging fixture
(apps/backend/src/scripts/staging-order-fixture.ts: system payment provider,
re-labelled so the supplier-order payment check accepts it), then walks:
  order (+ confirmation mail) -> supplier order create -> submit (simulation)
  -> admin-recorded shipment (shipped mail) -> invoice check -> refund (BLOCKED
  without a Stripe TEST key: refunds go through the Stripe API) -> mail list.
Prints one line per step with its duration and PASS / FAIL / BLOCKED, and
exits 1 on any FAIL. Stdlib only. Passwords come from the environment.

Refuses to run unless the API is local (127.0.0.1/localhost) and the backend
container reports AC_ENVIRONMENT=staging.

  ADMIN_EMAIL=.. ADMIN_PASSWORD=.. STORE_ID=sc_.. VARIANT_ID=variant_.. \\
  COMPOSE_DIR=/tmp/ac-staging-smoke.XXXX \\
    scripts/ops/rehearse_order.py [--api http://127.0.0.1:9000] [--mail http://127.0.0.1:8025] [--project ac-smoke]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

RESULTS: list[tuple[str, str, float, str]] = []


def http(method, url, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("content-type", "application/json")
    if token:
        req.add_header("authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw, code = r.read(), r.status
    except urllib.error.HTTPError as e:
        raw, code = e.read(), e.code
    try:
        return code, (json.loads(raw) if raw else {})
    except ValueError:
        return code, {"raw": raw[:200].decode("utf-8", "replace")}


def run_step(name, fn):
    t = time.time()
    try:
        note = fn() or ""
        status = "BLOCKED" if note.startswith("BLOCKED") else "PASS"
    except Exception as e:  # a failed step is a finding, keep going where possible
        note, status = str(e)[:400], "FAIL"
    dt = time.time() - t
    RESULTS.append((name, status, dt, note))
    print(f"{status:7} {dt:6.1f}s  {name}  {note}", flush=True)
    return status


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default="http://127.0.0.1:9000")
    ap.add_argument("--mail", default="http://127.0.0.1:8025")
    ap.add_argument("--project", default="ac-smoke")
    a = ap.parse_args()
    host = urllib.parse.urlparse(a.api).hostname
    if host not in ("127.0.0.1", "localhost"):
        print("refusing: --api must be local", file=sys.stderr)
        return 2
    env = os.environ
    for k in ("ADMIN_EMAIL", "ADMIN_PASSWORD", "STORE_ID", "VARIANT_ID", "COMPOSE_DIR"):
        if not env.get(k):
            print(f"set {k}", file=sys.stderr)
            return 2
    store, variant = env["STORE_ID"], env["VARIANT_ID"]
    email = env.get("FIXTURE_EMAIL", "rehearsal@example.test")
    dc = ["docker", "compose", "-p", a.project]
    cenv = {**env, "COMPOSE_FILE": "docker-compose.staging.yml"}
    ctx: dict = {}

    def exec_backend(args, extra_env=()):
        e = [x for kv in extra_env for x in ("-e", kv)]
        return subprocess.run(dc + ["exec", "-T", *e, "backend", *args], cwd=env["COMPOSE_DIR"], env=cenv,
                              capture_output=True, text=True, timeout=300)

    def preflight():
        r = exec_backend(["sh", "-c", 'echo "$AC_ENVIRONMENT"'])
        if r.stdout.strip() != "staging":
            raise RuntimeError(f"AC_ENVIRONMENT is {r.stdout.strip()!r}, not staging; stopping")
        code, out = http("POST", a.api + "/auth/user/emailpass", {"email": env["ADMIN_EMAIL"], "password": env["ADMIN_PASSWORD"]})
        if code != 200:
            raise RuntimeError(f"admin login {code}")
        ctx["token"] = out["token"]

    def fixture():
        r = exec_backend(["npx", "--no-install", "medusa", "exec", "./src/scripts/staging-order-fixture.js"],
                         [f"AC_STAGING_FIXTURES=1", f"STORE_ID={store}", f"VARIANT_ID={variant}", f"FIXTURE_EMAIL={email}"])
        m = re.search(r"STAGING_ORDER=(\{.*\})", r.stdout + r.stderr)
        if not m:
            raise RuntimeError("fixture failed: " + (r.stdout + r.stderr)[-300:])
        ctx["order"] = json.loads(m.group(1))
        return ctx["order"]["order_id"]

    def create_supplier_order():
        code, out = http("POST", a.api + "/admin/ac/supplier-orders",
                         {"store_id": store, "order_id": ctx["order"]["order_id"]}, ctx["token"])
        if code not in (200, 201):
            raise RuntimeError(f"{code} {out.get('code')} {json.dumps(out.get('reasons') or out.get('details') or '')[:200]}")
        sos = out.get("supplier_orders") or []
        so = sos[0] if sos and isinstance(sos[0], dict) else None
        if not so:
            raise RuntimeError("no supplier order in response: " + json.dumps(out)[:200])
        ctx["so"] = so
        return f"{so.get('id', '')} status={so.get('status')} connector={so.get('connector_kind')}"

    def submit():
        # With the simulation connector the create call already submits (and may ship).
        if ctx["so"].get("status") not in ("draft", "ready"):
            return f"already {ctx['so'].get('status')} after create (auto-submit, simulation)"
        code, out = http("POST", f"{a.api}/admin/ac/supplier-orders/{ctx['so']['id']}/submit", {"store_id": store}, ctx["token"])
        if code not in (200, 201, 202):
            raise RuntimeError(f"{code} {out.get('code')} {out.get('message')}")
        return str((out.get("supplier_order") or out).get("status", ""))

    def shipment():
        if ctx["so"].get("status") in ("shipped", "delivered"):
            return f"supplier order already {ctx['so']['status']} (simulation connector reports the parcel itself)"
        code, out = http("GET", f"{a.api}/admin/ac/supplier-orders/{ctx['so']['id']}?store_id={store}", None, ctx["token"])
        items = (out.get("supplier_order") or out).get("items") or []
        if code != 200 or not items:
            raise RuntimeError(f"cannot read supplier order items ({code})")
        body = {"store_id": store, "idempotency_key": "rehearsal-1", "carrier_code": "postnl",
                "tracking_number": "REHEARSAL1234", "status": "in_transit",
                "items": [{"supplier_order_item_id": i["id"], "quantity": i.get("quantity", 1)} for i in items]}
        code, out = http("POST", f"{a.api}/admin/ac/supplier-orders/{ctx['so']['id']}/shipments", body, ctx["token"])
        if code not in (200, 201):
            raise RuntimeError(f"{code} {out.get('code')} {out.get('message')}")

    def invoice():
        r = subprocess.run(dc + ["exec", "-T", "postgres", "sh", "-c",
                           'psql -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}" -Atc "select count(*) from information_schema.tables where table_name ilike \'%invoice%\'"'],
                           cwd=env["COMPOSE_DIR"], env=cenv, capture_output=True, text=True, timeout=60)
        if r.returncode != 0:
            raise RuntimeError("psql failed: " + r.stderr[-200:])
        return f"invoice tables: {r.stdout.strip()} (no invoice is issued without a refund/credit flow or seller env; verify by hand)"

    def refund():
        return "BLOCKED: refunds call the Stripe API; needs a Stripe TEST key (or the integration-test Stripe fixture server)"

    def mails():
        code, out = http("GET", a.mail + "/api/v1/messages")
        if code != 200:
            raise RuntimeError(f"mail catcher {code}")
        subs = [m.get("Subject", "") for m in out.get("messages", [])]
        return f"{len(subs)} mails: " + " | ".join(subs)[:300]

    if run_step("preflight (env=staging, admin login)", preflight) == "FAIL":
        return 1
    if run_step("order via system payment fixture", fixture) == "FAIL":
        return 1
    run_step("supplier order create", create_supplier_order)
    if "so" in ctx:
        run_step("supplier submit (simulation)", submit)
        run_step("ship (admin shipment)", shipment)
    run_step("invoice", invoice)
    run_step("refund", refund)
    run_step("mail via catcher", mails)
    return 1 if any(s == "FAIL" for _, s, _, _ in RESULTS) else 0


if __name__ == "__main__":
    sys.exit(main())
