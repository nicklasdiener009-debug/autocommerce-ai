#!/usr/bin/env python3
"""Multi-store config validator (B119-07).

Checks a JSON file that lists the stores to launch, and optionally the backend
env file, before go-live. It prints one line per finding and NEVER prints a
secret or a value of an env variable, only names and verdicts.

Statuses: BLOCK (do not go live), WARN (review). Exit 0 if no BLOCK, 1 if any
BLOCK, 2 on a usage or file error.

Config shape (see docs/operations/store-config-validation.md):
  {"stores": [{"store_id": "...", "payment_mode": "test" | "live",
     "mail_from": "shop@example.com", "legal_env_prefix": "LEGAL_SELLER_",
     "markets": [{"country": "nl", "currency": "eur", "locale": "nl-NL",
        "vat_bp": 2100, "shipping": {"amount_minor": 495, "free_from_minor": 5000}}]}]}

Usage:
  python3 -I scripts/ops/validate_store_config.py CONFIG.json [--env-file ENV] [--owner-approved-live]

Python 3.11+ standard library only.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

# D-045: flat rates incl. VAT, free from EUR 50. D-021 test VAT rates (not a tax opinion).
D045_SHIPPING = {"nl": (495, 5000), "de": (595, 5000)}
D021_VAT_BP = {"nl": 2100, "de": 1900}
COUNTRY_LOCALES = {"nl": {"nl-NL"}, "de": {"de-DE"}}
CURRENCY_BY_COUNTRY = {"nl": "eur", "de": "eur"}
LEGAL_SUFFIXES = ("NAME", "ADDRESS", "EMAIL", "PHONE", "VAT_ID", "REGISTER", "KVK", "REPRESENTATIVE")
LEGAL_REQUIRED = ("NAME", "ADDRESS", "EMAIL")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PLACEHOLDER_HOSTS = ("example.com", "example.org", "example.net", "localhost", "test.invalid")

Row = tuple[str, str, str]


def _parse_env(text: str) -> dict[str, str]:
    env: dict[str, str] = {}
    for raw in text.lstrip("﻿").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if re.match(r"export\s", line):
            line = line[6:].lstrip()
        k, _, v = line.partition("=")
        v = v.strip()
        if v[:1] in "'\"" and len(v) > 1 and v.find(v[0], 1) != -1:
            v = v[1:v.find(v[0], 1)]
        env[k.strip()] = v
    return env


def _is_int(v: object) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def validate(cfg: object, env: dict[str, str] | None = None, owner_live: bool = False) -> list[Row]:
    rows: list[Row] = []
    add = lambda s, w, m: rows.append((s, w, m))  # noqa: E731
    if not isinstance(cfg, dict) or not isinstance(cfg.get("stores"), list) or not cfg["stores"]:
        return [("BLOCK", "config", "needs a non-empty 'stores' list")]
    seen_ids: set[str] = set()
    seen_from: dict[str, str] = {}
    for i, st in enumerate(cfg["stores"]):
        sid = st.get("store_id") if isinstance(st, dict) else None
        w = f"store[{i}]" if not isinstance(sid, str) or not sid else f"store {sid}"
        if not isinstance(st, dict):
            add("BLOCK", w, "must be an object")
            continue
        if not isinstance(sid, str) or not sid.strip():
            add("BLOCK", w, "store_id missing")
        elif sid in seen_ids:
            add("BLOCK", w, "duplicate store_id")
        else:
            seen_ids.add(sid)
        # payment mode
        mode = st.get("payment_mode")
        if mode not in ("test", "live"):
            add("BLOCK", w, "payment_mode must be test or live")
        elif mode == "live":
            add("WARN" if owner_live else "BLOCK", w,
                "payment_mode live" + (" (owner approved)" if owner_live else " without owner approval"))
        # mail sender
        mf = st.get("mail_from")
        if not isinstance(mf, str) or not mf.strip():
            add("BLOCK", w, "mail_from missing")
        else:
            addr = mf[mf.rfind("<") + 1:mf.rfind(">")] if "<" in mf and ">" in mf else mf
            if not EMAIL_RE.match(addr.strip()):
                add("BLOCK", w, "mail_from is not an e-mail address")
            elif addr.strip().lower().rsplit("@", 1)[1] in PLACEHOLDER_HOSTS:
                add("WARN", w, "mail_from uses a placeholder domain")
            owner = seen_from.get(addr.strip().lower())
            if owner and owner != sid:
                add("WARN", w, f"mail_from shared with store {owner}")
            seen_from.setdefault(addr.strip().lower(), str(sid))
        # markets
        markets = st.get("markets")
        if not isinstance(markets, list) or not markets:
            add("BLOCK", w, "needs at least one market")
            markets = []
        seen_c: set[str] = set()
        for m in markets:
            if not isinstance(m, dict):
                add("BLOCK", w, "market must be an object")
                continue
            c = m.get("country")
            mw = f"{w} market {c}"
            if not isinstance(c, str) or not re.fullmatch(r"[a-z]{2}", c):
                add("BLOCK", w, "market country must be a lowercase 2-letter code")
                continue
            if c in seen_c:
                add("BLOCK", mw, "duplicate market")
            seen_c.add(c)
            cur, loc = m.get("currency"), m.get("locale")
            if not isinstance(cur, str) or not re.fullmatch(r"[a-z]{3}", cur):
                add("BLOCK", mw, "currency must be a lowercase ISO 4217 code")
            elif c in CURRENCY_BY_COUNTRY and cur != CURRENCY_BY_COUNTRY[c]:
                add("BLOCK", mw, f"currency {cur} contradicts the market (expected {CURRENCY_BY_COUNTRY[c]})")
            if not isinstance(loc, str) or not re.fullmatch(r"[a-z]{2}-[A-Z]{2}", loc):
                add("BLOCK", mw, "locale must look like nl-NL")
            elif c in COUNTRY_LOCALES and loc not in COUNTRY_LOCALES[c]:
                add("BLOCK", mw, f"locale {loc} contradicts the market")
            elif loc[3:].lower() != c:
                add("WARN", mw, "locale region differs from the market country")
            vat = m.get("vat_bp")
            if not _is_int(vat) or not 0 < vat <= 3000:
                add("BLOCK", mw, "vat_bp must be an integer in basis points, 1..3000")
            elif c in D021_VAT_BP and vat != D021_VAT_BP[c]:
                add("WARN", mw, f"vat_bp differs from the D-021 test rate {D021_VAT_BP[c]}: accountant must confirm")
            sh = m.get("shipping")
            a = sh.get("amount_minor") if isinstance(sh, dict) else None
            fr = sh.get("free_from_minor") if isinstance(sh, dict) else None
            if not _is_int(a) or not _is_int(fr) or a < 0 or fr < 0:
                add("BLOCK", mw, "shipping needs integer amount_minor and free_from_minor (cents, >= 0)")
            else:
                if a == 0 and fr > 0:
                    add("BLOCK", mw, "contradictory shipping: free rate with a free-from threshold")
                if a > 0 and fr and fr <= a:
                    add("BLOCK", mw, "contradictory shipping: free-from threshold not above the rate")
                if c in D045_SHIPPING and (a, fr) != D045_SHIPPING[c]:
                    add("WARN", mw, f"shipping differs from D-045 {D045_SHIPPING[c][0]}/{D045_SHIPPING[c][1]} cents")
        # legal env
        if env is not None:
            pre = st.get("legal_env_prefix", "LEGAL_SELLER_")
            if not isinstance(pre, str) or not re.fullmatch(r"[A-Z][A-Z0-9_]*_", pre):
                add("BLOCK", w, "legal_env_prefix must look like LEGAL_SELLER_")
            else:
                for s in LEGAL_SUFFIXES:
                    if not env.get(pre + s, "").strip():
                        add("BLOCK" if s in LEGAL_REQUIRED else "WARN", w, f"legal env {pre}{s} missing")
                le = env.get(pre + "EMAIL", "").strip()
                if le and not EMAIL_RE.match(le):
                    add("BLOCK", w, f"legal env {pre}EMAIL is not an e-mail address")
    if env is not None and env.get("MAIL_TRANSPORT") == "off":
        add("WARN", "env", "MAIL_TRANSPORT=off: no store can send order mail")
    return rows


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("config")
    p.add_argument("--env-file")
    p.add_argument("--owner-approved-live", action="store_true")
    a = p.parse_args(argv)
    try:
        cfg = json.loads(Path(a.config).read_text(encoding="utf-8"))
        env = _parse_env(Path(a.env_file).read_text(encoding="utf-8")) if a.env_file else None
    except (OSError, UnicodeDecodeError, ValueError):
        print("cannot read or parse the config or env file", file=sys.stderr)
        return 2
    rows = validate(cfg, env, a.owner_approved_live)
    for s, w, m in rows:
        print(f"{s:5} {w}: {m}")
    blocks = sum(r[0] == "BLOCK" for r in rows)
    warns = sum(r[0] == "WARN" for r in rows)
    print(f"\n{blocks} BLOCK, {warns} WARN -> {'NOT READY' if blocks else 'no blockers'}")
    return 1 if blocks else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception:
        print("validator failed unexpectedly (no details printed on purpose)", file=sys.stderr)
        sys.exit(2)
