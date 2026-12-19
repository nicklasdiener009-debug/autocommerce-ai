#!/usr/bin/env python3
"""Check the LEGAL_SELLER_* form for completeness and format (B162-03).

  python3 -I scripts/ops/legal_seller_check.py FILE

Reads KEY=VALUE lines (see docs/operations/legal-seller.template.env). Prints one line per
problem with the key name only (never a value). Exit 0 when complete, 1 on problems, 2 on a
usage or file error. Python 3.11+ standard library only.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

REQUIRED = [
    "LEGAL_SELLER_NAME", "LEGAL_SELLER_STREET", "LEGAL_SELLER_POSTAL_CODE", "LEGAL_SELLER_CITY",
    "LEGAL_SELLER_COUNTRY", "LEGAL_SELLER_VAT_ID", "LEGAL_SELLER_EMAIL", "LEGAL_SELLER_PHONE",
    "LEGAL_SELLER_REGISTER", "LEGAL_SELLER_REPRESENTATIVE", "LEGAL_RETURN_ADDRESS", "LEGAL_DELIVERY_DAYS",
]
PLACEHOLDER = re.compile(r"\[not configured\]|todo|changeme|example\.(?:com|net|org)|xxx|lorem|tbd", re.I)
EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[A-Za-z]{2,}")
PHONE = re.compile(r"\+\d[\d\s().-]{6,18}\d")
# Country prefix -> pattern of the part after it (format only, no checksum)
VAT = {
    "AT": r"U\d{8}", "BE": r"[01]\d{9}", "BG": r"\d{9,10}", "CY": r"\d{8}[A-Z]", "CZ": r"\d{8,10}",
    "DE": r"\d{9}", "DK": r"\d{8}", "EE": r"\d{9}", "EL": r"\d{9}", "ES": r"[A-Z0-9]\d{7}[A-Z0-9]",
    "FI": r"\d{8}", "FR": r"[A-Z0-9]{2}\d{9}", "HR": r"\d{11}", "HU": r"\d{8}", "IE": r"[A-Z0-9]{8,9}",
    "IT": r"\d{11}", "LT": r"(?:\d{9}|\d{12})", "LU": r"\d{8}", "LV": r"\d{11}", "MT": r"\d{8}",
    "NL": r"\d{9}B\d{2}", "PL": r"\d{10}", "PT": r"\d{9}", "RO": r"\d{2,10}", "SE": r"\d{12}",
    "SI": r"\d{8}", "SK": r"\d{10}",
}


# Keys the backend env file carries (invoices); the rest belong to the storefront env file.
BACKEND_KEYS = {"LEGAL_SELLER_NAME", "LEGAL_SELLER_STREET", "LEGAL_SELLER_POSTAL_CODE", "LEGAL_SELLER_CITY",
                "LEGAL_SELLER_COUNTRY", "LEGAL_SELLER_VAT_ID", "LEGAL_SELLER_EMAIL", "LEGAL_SELLER_KEY"}


def parse(text: str) -> dict[str, str]:
    env: dict[str, str] = {}
    for raw in text.lstrip("\ufeff").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        v = v.strip()
        if v and v[0] in "'\"" and v.find(v[0], 1) != -1:
            v = v[1:v.find(v[0], 1)]
        else:
            v = re.split(r"\s#", v)[0].strip()
        env[k.strip().removeprefix("export ").strip()] = v
    return env


def validate(env: dict[str, str]) -> list[tuple[str, str]]:
    """Return (key, problem) pairs; empty means complete. Never includes values."""
    out: list[tuple[str, str]] = []
    for k in REQUIRED:
        v = env.get(k, "").strip()
        if not v:
            out.append((k, "missing"))
        elif PLACEHOLDER.search(v):
            out.append((k, "looks like a placeholder"))
    if not (env.get("LEGAL_SELLER_KVK", "").strip() or env.get("LEGAL_SELLER_REGISTRATION", "").strip()):
        out.append(("LEGAL_SELLER_KVK", "fill LEGAL_SELLER_KVK or LEGAL_SELLER_REGISTRATION"))
    bad = {k for k, _ in out}
    g = lambda k: env.get(k, "").strip()  # noqa: E731
    if "LEGAL_SELLER_COUNTRY" not in bad and not re.fullmatch(r"[A-Z]{2}", g("LEGAL_SELLER_COUNTRY")):
        out.append(("LEGAL_SELLER_COUNTRY", "must be a two-letter code such as NL"))
    if "LEGAL_SELLER_EMAIL" not in bad and not EMAIL.fullmatch(g("LEGAL_SELLER_EMAIL")):
        out.append(("LEGAL_SELLER_EMAIL", "not a valid e-mail address"))
    if "LEGAL_SELLER_PHONE" not in bad and not PHONE.fullmatch(g("LEGAL_SELLER_PHONE")):
        out.append(("LEGAL_SELLER_PHONE", "use international format, e.g. +31 20 123 4567"))
    if "LEGAL_SELLER_VAT_ID" not in bad:
        vat = re.sub(r"[\s.-]", "", g("LEGAL_SELLER_VAT_ID")).upper()
        pre, rest = vat[:2], vat[2:]
        if pre not in VAT or not re.fullmatch(VAT[pre], rest):
            out.append(("LEGAL_SELLER_VAT_ID", "not an EU VAT id (country prefix + digits, e.g. NL123456789B01)"))
    if "LEGAL_SELLER_POSTAL_CODE" not in bad and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 -]{2,9}", g("LEGAL_SELLER_POSTAL_CODE")):
        out.append(("LEGAL_SELLER_POSTAL_CODE", "not a valid postal code"))
    if "LEGAL_DELIVERY_DAYS" not in bad and not re.fullmatch(r"\d{1,2}(?:\s*-\s*\d{1,2})?", g("LEGAL_DELIVERY_DAYS")):
        out.append(("LEGAL_DELIVERY_DAYS", "use working days like 2-4"))
    key = g("LEGAL_SELLER_KEY")
    if key and not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", key):
        out.append(("LEGAL_SELLER_KEY", "only letters, digits, - and _ (max 64)"))
    return out


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print(__doc__)
        return 2
    try:
        env = parse(Path(argv[0]).read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError) as e:
        print(f"cannot read file: {type(e).__name__}", file=sys.stderr)
        return 2
    problems = validate(env)
    for k, m in problems:
        print(f"BLOCK {k}: {m}")
    print(f"legal seller: {len(problems)} problem(s) -> {'INCOMPLETE' if problems else 'complete'}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
