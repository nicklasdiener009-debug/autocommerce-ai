#!/usr/bin/env python3
"""Rehearse "publish one product to a store" on the private staging stack.

AG-015-42, launch-rehearsal finding F-05. Walks the whole route with a
SYNTHETIC supplier feed and two admin users (four eyes stay intact: the
second admin decides the approvals), using only the admin API:

  supplier -> import (3 syncs) -> lifecycle/research CLI hand-off -> Dutch
  texts, image, category -> costs and attestations -> store price ->
  validation run -> launch package -> launch + publication approvals ->
  accept -> publish -> shopper check

TEST data only: no Stripe, no real supplier, no money. Stdlib only.

Usage:
  ADMIN_A_EMAIL=.. ADMIN_A_PASSWORD=.. ADMIN_B_EMAIL=.. ADMIN_B_PASSWORD=.. \\
    scripts/ops/rehearse_publish.py [--api http://127.0.0.1:9000] \\
      [--store-id acstore_...] [--shop-key pk_...] [--price-minor 3995]

Set CATALOGUE_IMAGE_HOSTS in staging.env and REHEARSAL_IMAGE_URL to a real image on that host before the import.
Create the two admins first (medusa user -e .. -p ..). Two steps cannot be
done through the API and the script stops with the exact command:
  1. the backfill/research CLIs (`medusa exec ./src/scripts/lifecycle-backfill.js`,
     `research-generate.js`, `research-score.js`), run once after the import;
  2. clearing `restart_required` after the store's first price
     (`store-restarted.js`, with backend and worker stopped; docs/operations/launch-rehearsal.md).
Re-run the script after each; it continues where the state allows.
Passwords come from the environment and are never printed.
"""
from __future__ import annotations

import argparse
import csv
import datetime
import io
import json
import os
import sys
import urllib.error
import urllib.request

SUPPLIER = "demo-feed"
# The import accepts only https images from CATALOGUE_IMAGE_HOSTS, and validation fetches
# them (images.valid). With a real image host set REHEARSAL_IMAGE_URL (and
# CATALOGUE_IMAGE_HOSTS). Without one the feed has no image and the script stops
# once with the command that gives the product the bundled demo image (set-demo-image).
IMAGE_URL = os.environ.get("REHEARSAL_IMAGE_URL", "")
EXT_PRODUCT = "DEMO-LAMP"
EXT_VARIANT = "DEMO-LAMP-STD"
CSV_COLUMNS = [
    "product_id", "variant_id", "sku", "ean", "size", "name_de", "name_nl",
    "description_de", "description_nl", "brand", "category", "images",
    "net_price", "currency", "availability", "qty", "updated_at",
]
MAPPING = {
    "external_product_id": "product_id", "external_variant_id": "variant_id",
    "sku": "sku", "gtin": "ean", "option.Größe": "size",
    "title.de-DE": "name_de", "title.nl-NL": "name_nl",
    "description.de-DE": "description_de", "description.nl-NL": "description_nl",
    "brand": "brand", "category_ref": "category", "images": "images",
    "cost": "net_price", "cost_currency": "currency",
    "stock_state": "availability", "quantity": "qty",
    "source_updated_at": "updated_at",
}


class Stop(Exception):
    pass


class Api:
    def __init__(self, base: str, email: str, password: str):
        self.base = base.rstrip("/")
        r = self.call("POST", "/auth/user/emailpass", {"email": email, "password": password}, auth=False)
        self.token = r["token"]

    def call(self, method: str, path: str, body=None, auth: bool = True, ok=(200, 201, 202)):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("content-type", "application/json")
        if auth:
            req.add_header("authorization", f"Bearer {self.token}")
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                raw = resp.read()
                code = resp.status
        except urllib.error.HTTPError as e:
            raw, code = e.read(), e.code
        try:
            out = json.loads(raw) if raw else {}
        except ValueError:
            out = {"raw": raw[:200].decode("utf-8", "replace")}
        if code not in ok:
            out["_status"] = code
            extra = {k: v for k, v in out.items() if k in ("reasons", "details", "readiness")}
            raise Stop(f"{method} {path} -> {code} {out.get('code', '')} {out.get('message', '')} {json.dumps(extra)[:600] if extra else ''}".strip())
        return out


def step(msg: str) -> None:
    print(f"== {msg}")


def feed_csv() -> str:
    seen = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(CSV_COLUMNS)
    w.writerow([
        EXT_PRODUCT, EXT_VARIANT, "DEMO-LAMP-1", "4006381333931", "Standard",
        "Tischlampe Demo", "Tafellamp demo",
        "Synthetische Tischlampe für die Generalprobe des Starttags, nur zum Testen, nicht käuflich.",
        "Synthetische tafellamp voor de generale repetitie van de lanceerdag, alleen om te testen.",
        "Demo Brand", "demo", IMAGE_URL, "11,50", "EUR", "auf Lager", "25", seen,
    ])
    return buf.getvalue()


def supplier_config() -> dict:
    return {
        "id": SUPPLIER, "name": "Demo feed (synthetic)", "integration_type": "csv_feed",
        "external_account_ref": None, "feed": {"kind": "upload"}, "auth": {"method": "none"},
        "markets": ["DE", "NL"], "currencies": ["EUR"], "categories": [],
        "capabilities": {
            "products": True, "product_updates": False, "stock": True, "stock_full_snapshot": True,
            "prices": True, "prices_full_snapshot": False, "content": True, "images": True, "metadata": False,
        },
        "mapping": {
            "fields": MAPPING, "decimal_separator": ",", "cost_includes_vat": False,
            "stock_states": {"auf Lager": "in_stock", "nicht verfügbar": "out_of_stock"},
            "attribute_keys": {}, "ordering": "source_timestamp",
        },
        "rate_limit": {"requests_per_minute": 60, "max_concurrent": 1}, "schedule": {},
    }


def wait_run(a: Api, report: str) -> None:
    import time
    for _ in range(120):
        run = a.call("GET", report)["run"]
        if run["status"] != "running":
            if run["status"] != "succeeded":
                raise Stop(f"sync {run['kind']} ended {run['status']}")
            return
        time.sleep(1)
    raise Stop("sync did not finish")


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--api", default="http://127.0.0.1:9000")
    p.add_argument("--store-id", help="registry store (default: the first store)")
    p.add_argument("--shop-key", help="publishable key of the store, for the shopper check")
    p.add_argument("--price-minor", type=int, default=3995)
    args = p.parse_args(argv)
    env = os.environ
    try:
        creds = [env[k] for k in ("ADMIN_A_EMAIL", "ADMIN_A_PASSWORD", "ADMIN_B_EMAIL", "ADMIN_B_PASSWORD")]
    except KeyError as e:
        print(f"set {e.args[0]} (two different admin users are required)", file=sys.stderr)
        return 2
    if creds[0] == creds[2]:
        print("the two admin users must differ (four eyes)", file=sys.stderr)
        return 2
    try:
        return run(args, creds)
    except Stop as e:
        print(f"STOP: {e}", file=sys.stderr)
        return 1


def run(args, creds) -> int:
    a, b = Api(args.api, creds[0], creds[1]), Api(args.api, creds[2], creds[3])
    step("store")
    stores = a.call("GET", "/admin/ac/stores")["stores"]
    store = next((s for s in stores if s["id"] == args.store_id), None) if args.store_id else (stores[0] if stores else None)
    if not store:
        raise Stop("no registry store (run the demo seed first)")
    sid = store["id"]
    market = store["market"]
    print(f"  store {sid} market {market}")

    step("supplier and import")
    if not any(s["id"] == SUPPLIER for s in a.call("GET", "/admin/ac/suppliers")["suppliers"]):
        a.call("POST", "/admin/ac/suppliers", supplier_config())
        a.call("POST", f"/admin/ac/suppliers/{SUPPLIER}/status", {"status": "active"})
    for kind in ("full_import", "stock_only", "price_only"):
        r = a.call("POST", f"/admin/ac/suppliers/{SUPPLIER}/sync", {"kind": kind, "content": feed_csv(), "confirm_updates": True})
        wait_run(a, r["report"])
    print("  imported (3 syncs succeeded)")

    step("link, lifecycle")
    cands = a.call("GET", "/admin/ac/research/candidates?limit=100")["candidates"]
    mine = [c for c in cands if c["supplier_id"] == SUPPLIER]
    if not mine or mine[0]["latest_score"] is None:
        raise Stop(
            "run once in the backend container: medusa exec ./src/scripts/lifecycle-backfill.js, "
            "research-generate.js, research-score.js; then run this script again"
        )
    link_id, product_id = mine[0]["link_id"], mine[0]["product_id"]
    view = a.call("GET", f"/admin/ac/suppliers/products/{link_id}")["link"]
    variant_id = view["variants"][0]["variant_id"]
    print(f"  link {link_id} product {product_id}")

    step("texts, image, category")
    prod = a.call("GET", f"/admin/products/{product_id}?fields=id,categories.id,images.id,options.id,options.values.id")["product"]
    if not prod.get("categories"):
        cat = next((c for c in a.call("GET", "/admin/product-categories?handle=demo-lamps")["product_categories"]), None)
        cat = cat or a.call("POST", "/admin/product-categories", {"name": "Demo", "handle": "demo-lamps", "is_active": True})["product_category"]
        a.call("POST", f"/admin/products/{product_id}", {
            "categories": [{"id": cat["id"]}],
        })
        # The content gate wants parcel data per variant (weight in g, size in mm).
        a.call("POST", f"/admin/products/{product_id}/variants/{variant_id}", {"weight": 800, "length": 300, "width": 200, "height": 200})
        option = prod["options"][0]
        a.call("POST", "/admin/translations/batch", {"create": [
            {"reference": "product_option", "reference_id": option["id"], "locale_code": "nl-NL", "translations": {"title": "Maat"}},
            {"reference": "product_option_value", "reference_id": option["values"][0]["id"], "locale_code": "nl-NL", "translations": {"value": "Standaard"}},
            {"reference": "product_variant", "reference_id": variant_id, "locale_code": "nl-NL", "translations": {"title": "Standaard"}},
        ]})

    prod = a.call("GET", f"/admin/products/{product_id}?fields=id,images.id")["product"]
    if not prod.get("images"):
        raise Stop(
            f"the product has no image: run once in the backend container `PRODUCT_ID={product_id} medusa exec "
            "./src/scripts/set-demo-image.js` (bundled demo image with alt text), or set REHEARSAL_IMAGE_URL "
            "to a real https image on a CATALOGUE_IMAGE_HOSTS host and run the import again"
        )

    step("costs, attestations, price")
    for m in ("nl", "de"):
        for kind, value in (("payment_fee_bp", "200"), ("payment_fee_fixed_minor", "25")):
            a.call("POST", "/admin/ac/validation/cost-inputs", {"market": m, "kind": kind, "value": value})
        a.call("POST", f"/admin/ac/validation/links/{link_id}/cost-inputs", {"market": m, "kind": "shipping_cost_minor", "value": "495"})
    h = a.call("GET", f"/admin/ac/validation/links/{link_id}?store_id={sid}")["catalogue"]["hash"]
    for kind in ("safety", "legal", "ip", "claims"):
        a.call("POST", f"/admin/ac/validation/links/{link_id}/attestations", {
            "kind": kind, "decision": "confirmed", "reason_code": "evidence_reviewed", "catalogue_hash": h,
        })
    a.call("POST", f"/admin/ac/stores/{sid}/prices", {"prices": [{"variant_id": variant_id, "amount": args.price_minor, "currency": "eur"}]})

    step("validation run")
    a.call("POST", "/admin/ac/validation/runs", {"link_id": link_id, "store_id": sid})
    v = a.call("GET", f"/admin/ac/validation/links/{link_id}?store_id={sid}")
    if not v["eligible"]:
        raise Stop(f"not eligible: {v['reasons']}")

    step("launch package")
    st = next(s for s in a.call("GET", "/admin/ac/stores")["stores"] if s["id"] == sid)
    if st["restart_required"]:
        raise Stop(
            "the store's first price needs a restart: stop backend and worker, run "
            "`medusa exec ./src/scripts/store-restarted.js` (STORE_IDS=" + sid + "), start them again, "
            "then run this script again"
        )
    if not st["publication_enabled"]:
        a.call("POST", f"/admin/ac/stores/{sid}/switch", {"publication_enabled": True})
    pkg = a.call("POST", "/admin/ac/launch/packages", {"link_id": link_id, "store_id": sid})["package"]
    ids = {}
    for kind in ("launch", "publication"):
        ap = a.call("POST", f"/admin/ac/launch/packages/{pkg['id']}/approvals", {"subject_type": kind, "store_id": sid})["approval"]
        b.call("POST", f"/admin/ac/approvals/{ap['id']}/decision", {"decision": "approved"})  # the second admin decides
        ids[kind] = ap["id"]
    a.call("POST", f"/admin/ac/launch/packages/{pkg['id']}/accept", {"approval_id": ids["launch"], "store_id": sid})

    step("publish")
    ev = a.call("POST", "/admin/ac/launch/publish", {"package_id": pkg["id"], "approval_id": ids["publication"], "store_id": sid})["event"]
    print(f"  publication event {ev['id']} status {ev['status']}")
    if ev["status"] != "applied":
        raise Stop(f"publication not applied: {ev['status']}")

    if args.shop_key:
        step("shopper check")
        regs = json.load(urllib.request.urlopen(urllib.request.Request(args.api + "/store/regions", headers={"x-publishable-api-key": args.shop_key})))
        country = "de" if market == "de" else "nl"
        region = next(r["id"] for r in regs["regions"] if r["countries"][0]["iso_2"] == country)
        url = f"{args.api}/store/products?handle=imp-sup-{SUPPLIER}-demo-lamp&fields=handle,*variants.calculated_price&region_id={region}&country_code={country}"
        prods = json.load(urllib.request.urlopen(urllib.request.Request(url, headers={"x-publishable-api-key": args.shop_key})))["products"]
        if not prods:
            raise Stop("the product is not visible to shoppers of the store")
        print("  shopper sees", prods[0]["handle"], prods[0]["variants"][0]["calculated_price"]["calculated_amount"])
    print("PUBLISH REHEARSAL OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
