#!/usr/bin/env python3
"""Go-live preflight check for the backend environment file (AG-015-22).

Reads one env file (KEY=VALUE lines) and checks every secret and switch the
backend needs before it is started for real. It prints one status line per
variable and which scheduled jobs would run. It NEVER prints a value, only
names, lengths-as-verdicts and statuses.

Statuses: OK, WARN (review), BLOCK (do not go live). Exit 0 if no BLOCK,
1 if any BLOCK, 2 on a usage or file error.

A live Stripe key (sk_live_ / rk_live_ / pk_live_ in any variable) is always a
BLOCK: the backend refuses every live key at boot while its payment paths are
TEST-only (guard.ts LIVE_PAYMENT_PATHS_READY = false, B119-10).
``--owner-approved-live`` is kept for later and no longer downgrades it.

Usage:
  python3 -I scripts/ops/preflight.py ENV_FILE [--owner-approved-live]

Not covered: variables read dynamically (process.env[name], e.g. supplier secret refs).
Duplicate keys: the last one wins. Switch names like "test" inside a random secret can
BLOCK it (fail safe). The jobs table is static.

Variables marked "branch" are read by code that is on a wave 2 branch and not
yet on main; they are checked now so the file is ready when it lands. Keep
SPECS in step with `grep process.env apps/backend/src` (a unit test checks the
names that main reads are all listed).

Python 3.11+ standard library only.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

MIN_SECRET_LEN = 32
# The backend refuses every live key at boot (B119-10); owner approval cannot
# change that, only a code change plus a decision record (D-020).
LIVE_REFUSED = "LIVE Stripe key: backend refuses to boot (payment paths TEST-only)"
LIVE_KEY_RE = re.compile(r"(?:sk|rk)_live_")
PK_LIVE_RE = re.compile(r"pk_live_")
WEAK_WORDS = ("changeme", "change-me", "secret", "password", "example", "dummy",
              "test", "local-dev", "todo", "xxxx", "supersecret")

# kind: secret | url | enum | text | number
# req: True = BLOCK when missing/empty; False = WARN (or INFO when optional)
SPECS = [
    # name, kind, required, extra, note
    ("DATABASE_URL", "url", True, None, "Postgres connection"),
    ("REDIS_URL", "url", True, None, "Redis (locks, rate limits, events)"),
    ("JWT_SECRET", "secret", True, None, "Medusa auth"),
    ("COOKIE_SECRET", "secret", True, None, "Medusa cookies"),
    ("AUTH_MFA_ENCRYPTION_KEY", "secret", True, None, "admin MFA"),
    ("STORE_CORS", "url", True, None, "storefront origins"),
    ("ADMIN_CORS", "url", True, None, "admin origins"),
    ("AUTH_CORS", "url", True, None, "auth origins"),
    ("STOREFRONT_URL", "url", True, None, "links in mails"),
    ("MEDUSA_WORKER_MODE", "enum", True, ("shared", "server", "worker"), "jobs only run in worker/shared"),
    ("NODE_ENV", "enum", True, ("production",), "must be production at go-live"),
    ("AC_ENVIRONMENT", "text", False, None, "label (staging/production)"),
    ("STORE_READ_CACHE_TTL_MS", "text", False, None, "optional: store read cache TTL ms (default 10000)"),
    ("AC_ALLOW_LIVE_PAYMENTS", "livepolicy", False, None, "B115-02 live policy; code-gated off"),
    ("AC_LIVE_PAYMENT_STORES", "livepolicy", False, None, "B115-02 live store list; code-gated off"),
    ("STRIPE_TEST_SECRET_KEY", "stripe", True, None, "Stripe secret key; mode checked"),
    ("STRIPE_LIVE_SECRET_KEY", "livepolicy", False, None, "B132-08 live key name (only place a live key may go); code-gated off"),
    ("STRIPE_WEBHOOK_SECRET", "webhook", True, None, "Stripe webhook signing secret"),
    ("STRIPE_LIVE_WEBHOOK_SECRET", "livepolicy", False, None, "B132-08 live webhook secret; code-gated off"),
    ("STRIPE_WEBHOOK_SECRET_PREVIOUS", "webhook", False, None, "rotation, verify-only, optional"),
    ("CHECKOUT_RETURN_SECRET", "secret", True, None, "branch: signs checkout return links"),
    ("CHECKOUT_RETURN_SECRET_PREVIOUS", "secret", False, None, "branch: rotation, optional"),
    ("ORDER_LINK_SECRET", "secret", True, None, "signs order-status links in mails"),
    ("ORDER_LINK_SECRET_PREVIOUS", "secret", False, None, "rotation, verify-only, optional"),
    ("LOG_HASH_SECRET", "secret", True, None, "branch: hashes identifiers in logs"),
    ("PII_HASH_SECRET", "secret", True, None, "branch: HMAC of sender e-mail"),
    ("SUPPORT_EMAIL_HASH_KEY", "secret", True, None, "support e-mail hashing"),
    ("MARKETING_CONSENT_HASH_KEY", "secret", True, None, "consent e-mail hashing"),
    ("MAIL_TRANSPORT", "enum", True, ("smtp", "noop"), "real mail needs smtp (noop renders only; memory is tests only)"),
    ("MAIL_FROM", "text", True, None, "sender address"),
    ("MAIL_SUPPORT_CONTACT", "text", True, None, "support contact in mails"),
    ("SMTP_HOST", "text", False, None, "required when MAIL_TRANSPORT=smtp"),
    ("SMTP_PORT", "number", False, None, "required when MAIL_TRANSPORT=smtp"),
    ("SMTP_USER", "text", False, None, "SMTP login"),
    ("SMTP_PASSWORD", "secret16", False, None, "SMTP password"),
    ("NOTIFY_OPERATOR_EMAIL", "text", True, None, "operator alerts"),
    ("SUPPORT_ACK_TRANSPORT", "text", False, None, "support acknowledgement transport"),
    ("TRUSTED_PROXY_HOPS", "number", True, None, "rate limits use the real client IP"),
    ("RATE_LIMIT_PREFIX", "text", False, None, "Redis key prefix"),
    ("ORDER_LOCK_MAX_HOLD_SECONDS", "number", False, None, "branch: order lock hold limit"),
    ("STOREFRONT_SITE_URL", "url", False, None, "branch: canonical storefront URL"),
    ("STOREFRONT_INDEXING", "enum", False, ("on", "off"), "branch: search engine indexing"),
    ("CATALOGUE_GPSR_REQUIRED", "enum", False, ("1",), "branch: GPSR gate; only 1 (or unset) is allowed at go-live (B170-04)"),
    ("STOREFRONT_GPSR_REQUIRED", "enum", False, ("1",), "branch: GPSR gate; only 1 (or unset) is allowed at go-live (B170-04)"),
    ("DATA_RETENTION", "enum", False, ("off", "dry", "on"), "branch: retention job mode"),
    ("SUPPORT_INTAKE_SWEEP", "enum", False, ("off", "dry", "on"), "branch: support intake sweep"),
    ("FINANCE_LEDGER_BACKFILL", "enum", False, ("off", "dry", "on"), "branch: ledger backfill job"),
    ("COMMERCE_CEO_SCHEDULE", "enum", False, ("off", "on"), "gates the two commerce-ceo jobs"),
    ("AUTH_JWT_TTL_HOURS", "number", False, None, "optional: admin bearer token lifetime, 1-24 h (default 8; B119-03)"),
    ("ADMIN_SESSION_TTL_HOURS", "number", False, None, "optional: admin session cookie lifetime, 1-24 h (default 8; B119-03)"),
    # B178-02 (IR-204 L3): invoices and the OSS threshold job need the seller's EU country.
    ("LEGAL_SELLER_COUNTRY", "enum", True, ("AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI",
     "FR", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK"),
     "seller's EU member state (ISO alpha-2; GR for Greece)"),
    ("DROPSHIP_TRANSPORT_BY", "enum", False, ("seller", "supplier"),
     "who carries dropship transport; unset = OSS column 'review' (docs/operations/vat-oss.md)"),
    ("BIGBUY_ENABLED", "enum", False, ("0", "1"), "optional: BigBuy order adapter, off unless 1 (B174-08)"),
    ("CUSTOMER_ACCOUNTS_ENABLED", "enum", False, ("true",), "optional: customer accounts open only when exactly true; anything else (e.g. 1) keeps them closed (D-016)"),
    ("BIGBUY_API_BASE_URL", "text", False, None, "optional: BigBuy API base URL, host also in SUPPLIER_API_HOSTS"),
    ("BIGBUY_API_TOKEN", "secret", False, None, "optional: BigBuy API token (name only, never commit)"),
]

# Names read on main that need no go-live check (tuning, fixtures, tests, import helpers).
IGNORED = {
    "AC_EVENTS_QUEUE", "OSS_YEAR_TIMEZONE", "SUPPLIER_DISPATCH_COUNTRIES",
    "AI_BUDGET_EUR", "AI_PROVIDER", "CATALOGUE_IMAGE_HOSTS", "CATALOGUE_IMPORT_SALES_CHANNEL",
    "CATALOGUE_IMPORT_SHIPPING_PROFILE", "CATALOGUE_IMPORT_STOCK_LOCATION", "DISABLE_MEDUSA_ADMIN",
    "FC_RUNS", "IMAGE_MIRROR_BACKFILL_APPLY", "IMAGE_MIRROR_BACKFILL_LIMIT", "IMAGE_MIRROR_BASE_URL", "MAIL_ENV_LABEL", "PAYMENT_UNRECONCILED_MINUTES", "PAYMENT_WEBHOOK_DELAY_MS",
    "POST_PURCHASE_RETURN_POLICIES", "READY_QUEUE_MAX_WAITING", "READY_RATE_LIMIT", "EMAIL_EVENTS_RATE_LIMIT", "POST_PURCHASE_RISK_RULES", "REFUND_RECONCILE_SETTLE_MS",
    "RESEARCH_RULES_JSON", "SMTP_REQUIRE_TLS", "SMTP_SECURE", "START_IP_RATE_LIMIT",
    "START_RATE_LIMIT", "STATUS_RATE_LIMIT", "STATUS_REF_RATE_LIMIT", "STRIPE_FIXTURE_API_URL",
    "SUPPLIER_API_HOSTS", "SUPPLIER_FEED_DIR", "SUPPLIER_ORDER_ALLOW_SPLIT",
    "SUPPLIER_RECONCILE_SETTLE_MS", "SUPPLIER_TEST_ALLOW_LOCALHOST",
    "SUPPORT_CONTACT_EMAIL_RATE_LIMIT", "SUPPORT_CONTACT_IP_RATE_LIMIT", "TEST_TYPE",
    "MEDUSA_DISABLE_TELEMETRY", "MARKETING_SWEEP_MAX", "AC_E2E_FIXTURES", "MARKETING_MAIL_CATCHER_FILE", "SEED_SECOND_STORE",
    "STORE_CATALOGUE_CACHE_SECONDS", "TZ",  # B143-01 merge: B131-07 optional header TTL; B122-13 runtime TZ default
}

# job name -> (cron, gate variable and required value or None)
JOBS = [
    ("detect-unreconciled-payments", "*/5 * * * *", None),
    ("notification-retries", "* * * * *", None),
    ("publication-recovery", "*/5 * * * *", None),
    ("supplier-sync-scheduler", "*/5 * * * *", None),
    ("validation-expiry", "*/10 * * * *", None),
    ("marketing-ops-sync", "17 * * * *", None),
    ("measurement-stripe-sync", "30 3 * * *", None),
    ("commerce-ceo-cycles", "*/30 * * * *", ("COMMERCE_CEO_SCHEDULE", "on")),
    ("commerce-ceo-reports", "15 0 * * *", ("COMMERCE_CEO_SCHEDULE", "on")),
]
# switch variables that run a job only in mode "on" (dry = reports only)
SWITCH_JOBS = [
    ("data-retention", "DATA_RETENTION"),
    ("support-intake-sweep", "SUPPORT_INTAKE_SWEEP"),
    ("finance-ledger-backfill", "FINANCE_LEDGER_BACKFILL"),
]


def _parse_value(val: str) -> str:
    """Unquote first (closing quote found, rest discarded), else cut at whitespace + '#'."""
    if val and val[0] in "'\"":
        end = val.find(val[0], 1)
        # unterminated quote: keep everything after the opening quote
        return val[1:end] if end != -1 else val[1:]
    m = re.search(r"\s#", val)
    return (val[: m.start()] if m else val).rstrip()


def parse_env(text: str) -> dict[str, str]:
    """KEY=VALUE lines; `export ` allowed (space or tab); the LAST duplicate key wins;
    a leading BOM is ignored."""
    env: dict[str, str] = {}
    for raw in text.lstrip("\ufeff").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if re.match(r"export\s", line):
            line = line[6:].lstrip()
        if "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
            env[key] = _parse_value(val.strip())
    return env


def is_weak(val: str, min_len: int) -> str | None:
    if len(val) < min_len:
        return f"shorter than {min_len} characters"
    low = val.lower()
    if any(w in low for w in WEAK_WORDS):
        return "looks like a placeholder"
    if len(set(val)) < 8:
        return "low variety of characters"
    return None


SENDER_VARS = ("MAIL_FROM", "MAIL_SUPPORT_CONTACT", "NOTIFY_OPERATOR_EMAIL")
SENDER_ADDR_RE = re.compile(r"(?:^|<)\s*[^\s@<>]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*>?\s*$")
PLACEHOLDER_TLDS = (".invalid", ".test", ".example", ".localhost", ".local", ".internal")
PLACEHOLDER_DOMAINS = ("example.com", "example.net", "example.org", "localhost")
PLACEHOLDER_WORDS = ("changeme", "change-me", "placeholder", "your-", "your_", "todo", "xxx", "no-reply@example")


def sender_problem(val: str) -> str | None:
    """Why a sender/contact value cannot go to production (no value is echoed)."""
    low = val.lower()
    if any(w in low for w in PLACEHOLDER_WORDS):
        return "looks like a placeholder"
    m = SENDER_ADDR_RE.search(val.strip())
    if not m:
        return "not an e-mail address (name <user@domain> or user@domain)"
    dom = m.group(1).lower()
    if dom in PLACEHOLDER_DOMAINS or dom.endswith(PLACEHOLDER_TLDS) or any(dom.endswith("." + d) for d in PLACEHOLDER_DOMAINS):
        return "placeholder or reserved domain"
    return None


def check_all(env: dict[str, str], owner_live: bool = False) -> list[tuple[str, str, str]]:
    """Return (status, name, message) rows. Messages never contain values."""
    # owner_live: kept for the CLI; no effect since B119-10 (live keys always BLOCK).
    rows: list[tuple[str, str, str]] = []
    add = lambda s, n, m: rows.append((s, n, m))  # noqa: E731
    smtp = env.get("MAIL_TRANSPORT", "") == "smtp"
    seen_secrets: dict[str, str] = {}

    for name, kind, req, extra, note in SPECS:
        val = env.get(name, "")
        if not val:
            if name in ("SMTP_HOST", "SMTP_PORT") and smtp:
                add("BLOCK", name, "missing, needed because MAIL_TRANSPORT=smtp")
            elif req:
                add("BLOCK", name, f"missing ({note})")
            else:
                add("OK", name, "not set (optional)")
            continue
        if kind in ("secret", "secret16"):
            weak = is_weak(val, MIN_SECRET_LEN if kind == "secret" else 12)
            if weak:
                add("BLOCK" if kind == "secret" else "WARN", name, f"weak: {weak}")
            else:
                add("OK", name, "set, strong enough")
            seen_secrets[name] = val
        elif kind == "livepolicy":
            add("WARN", name, "set but has no effect: live payments are code-gated off (B119-10)")
        elif kind == "stripe":
            if LIVE_KEY_RE.search(val):
                add("BLOCK", name, LIVE_REFUSED)
            elif val.startswith(("sk_test_", "rk_test_")):
                add("OK", name, "test mode key")
            else:
                add("BLOCK", name, "not a Stripe key (expected sk_test_ or sk_live_)")
        elif kind == "webhook":
            add("OK" if val.startswith("whsec_") and len(val) >= 20 else "BLOCK", name,
                "set" if val.startswith("whsec_") and len(val) >= 20 else "does not look like a whsec_ secret")
        elif kind == "enum":
            allowed = extra
            if val not in allowed:
                add("BLOCK", name, f"must be one of {'|'.join(allowed)}")
            elif name == "MAIL_TRANSPORT" and val != "smtp":
                add("WARN", name, f"{val}: no real customer mail will be sent")
            elif name == "MEDUSA_WORKER_MODE" and val == "server":
                add("WARN", name, "server: jobs and event subscribers (paid orders, mails) do NOT run here; "
                    "a separate worker instance must run, or paid orders never appear "
                    "(docs/operations/worker-topology.md)")
            elif name == "MEDUSA_WORKER_MODE" and val == "shared":
                add("WARN", name, "shared: API and background work share one process; production runs "
                    "one server and one worker instance (docs/operations/worker-topology.md)")
            else:
                add("OK", name, f"{val}")
        elif kind == "url":
            if name in ("STORE_CORS", "ADMIN_CORS", "AUTH_CORS"):
                bad = [p for p in val.split(",") if not p.strip().startswith("https://")]
                add("BLOCK" if bad else "OK", name, "every origin must be https://" if bad else "https origins")
            elif name in ("DATABASE_URL", "REDIS_URL"):
                schemes = ("postgres://", "postgresql://") if name == "DATABASE_URL" else ("redis://", "rediss://")
                if not val.startswith(schemes):
                    add("BLOCK", name, f"must start with {' or '.join(schemes)}")
                elif re.search(r"//([^/]*@)?(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|::1)([:/?]|$)", val, re.I):
                    add("WARN", name, "points to localhost")
                else:
                    add("OK", name, "set")
            elif not val.startswith("https://"):
                add("BLOCK", name, "must be an https:// URL")
            else:
                add("OK", name, "https URL")
        elif kind == "number":
            ok = re.fullmatch(r"[0-9]+", val) is not None
            add("OK" if ok else "BLOCK", name, "number" if ok else "not a whole number")
        else:
            add("OK", name, "set")

    # one seller and one mail sender serve all stores: production needs real ones
    if env.get("NODE_ENV") == "production":
        for n in SENDER_VARS:
            if env.get(n):
                why = sender_problem(env[n])
                if why:
                    add("BLOCK", n, f"{why} (docs/operations/mail-sender-setup.md)")

    # secrets must differ from each other
    by_val: dict[str, list[str]] = {}
    for n, v in seen_secrets.items():
        by_val.setdefault(v, []).append(n)
    for names in by_val.values():
        if len(names) > 1:
            add("BLOCK", "+".join(sorted(names)), "same value reused for several secrets")

    # any live key anywhere in the file
    for n, v in env.items():
        if n != "STRIPE_TEST_SECRET_KEY" and LIVE_KEY_RE.search(v):
            add("BLOCK", n, "contains a LIVE Stripe key; " + LIVE_REFUSED)
        elif PK_LIVE_RE.search(v):
            add("BLOCK", n, "contains a LIVE Stripe publishable key; " + LIVE_REFUSED)
    sk = env.get("STRIPE_TEST_SECRET_KEY", "")
    if LIVE_KEY_RE.search(sk) and "STRIPE_TEST_SECRET_KEY" in env:
        pass  # already reported by the stripe check
    if env.get("STOREFRONT_INDEXING") == "on" and not env.get("STOREFRONT_SITE_URL", "").startswith("https://"):
        add("BLOCK", "STOREFRONT_INDEXING", "indexing on without an https STOREFRONT_SITE_URL")
    stripe_pair = [env.get(n, "") for n in ("STRIPE_TEST_SECRET_KEY", "STRIPE_WEBHOOK_SECRET")]
    if stripe_pair[0] and stripe_pair[0] == stripe_pair[1]:
        add("BLOCK", "STRIPE_TEST_SECRET_KEY+STRIPE_WEBHOOK_SECRET", "same value reused")
    if env.get("STRIPE_WEBHOOK_SECRET_PREVIOUS") and env["STRIPE_WEBHOOK_SECRET_PREVIOUS"] == env.get("STRIPE_WEBHOOK_SECRET"):
        add("WARN", "STRIPE_WEBHOOK_SECRET_PREVIOUS", "same value as STRIPE_WEBHOOK_SECRET: no rotation in progress, unset it")
    if env.get("SUPPLIER_DISPATCH_COUNTRIES", "").strip() and not env.get("DROPSHIP_TRANSPORT_BY"):
        add("WARN", "DROPSHIP_TRANSPORT_BY",
            "suppliers have dispatch countries but transport is undecided: OSS column stays 'review'")
    for n in ("DATA_RETENTION",):
        if env.get(n) == "on":
            add("WARN", n, "on: retention deletes data for real; confirm a dry run first")
    return rows


RESERVED_SUPPLIER = {"SUPPLIER_FEED_DIR", "SUPPLIER_FEED_HOSTS", "SUPPLIER_API_HOSTS",
                     "SUPPLIER_TEST_ALLOW_LOCALHOST", "SUPPLIER_ADMIN_RATE_LIMIT"}
SUPPLIER_VAR_RE = re.compile(r"SUPPLIER_([A-Z0-9]+(?:_[A-Z0-9]+)*?)__([A-Z0-9]+(?:_[A-Z0-9]+)*)")


def supplier_rows(env: dict[str, str], expected: list[str]) -> list[tuple[str, str, str]]:
    """Supplier credentials (B174-05). Never BLOCK: a supplier without credentials is
    disabled at runtime (auth_secret_missing), never half-enabled, so this only warns.
    Variable names are SUPPLIER_<ID>__<NAME> (ID upper-cased, hyphens as underscores)."""
    rows: list[tuple[str, str, str]] = []
    have: dict[str, list[str]] = {}
    for n, v in env.items():
        m = SUPPLIER_VAR_RE.fullmatch(n)
        if not m or n in RESERVED_SUPPLIER:
            continue
        have.setdefault(m.group(1), []).append(n)
        weak = "empty: supplier stays disabled" if not v else is_weak(v, 8)
        rows.append(("WARN" if weak else "OK", n, f"supplier secret {weak or 'set'}"))
    for sid in expected:
        key = sid.strip().upper().replace("-", "_")
        if key and key not in have:
            rows.append(("WARN", f"SUPPLIER_{key}__<NAME>",
                         f"no credentials for supplier {sid.strip()}: it stays disabled until the owner sets them"))
    return rows


def jobs_report(env: dict[str, str]) -> list[str]:
    mode = env.get("MEDUSA_WORKER_MODE", "")
    runs_jobs = mode in ("worker", "shared")
    out = []
    for name, cron, gate in JOBS:
        if not runs_jobs:
            state = "NO (worker mode is not worker/shared)"
        elif gate and env.get(gate[0], "") != gate[1]:
            state = f"NO ({gate[0]} is not {gate[1]})"
        else:
            state = "YES"
        out.append(f"  {state.split(' ')[0]:3} {name:32} {cron}" + ("" if state == "YES" else f"  {state[3:]}"))
    for name, var in SWITCH_JOBS:
        v = env.get(var, "off") or "off"
        if v not in ("off", "dry", "on"):
            v = "invalid"
        state = "NO" if (not runs_jobs or v == "off") else ("DRY" if v == "dry" else "YES")
        out.append(f"  {state:3} {name:32} {var}={v}")
    return out


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("env_file")
    p.add_argument("--owner-approved-live", action="store_true",
                   help="kept for later; no effect while live payments are code-gated off (D-051)")
    p.add_argument("--suppliers", default="",
                   help="comma list of launch supplier IDs expected to have SUPPLIER_<ID>__<NAME> credentials")
    a = p.parse_args(argv)
    path = Path(a.env_file)
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        print("cannot read env file (missing, unreadable or not UTF-8)", file=sys.stderr)
        return 2
    env = parse_env(text)
    rows = check_all(env, a.owner_approved_live)
    rows += supplier_rows(env, [x for x in a.suppliers.split(",") if x.strip()])
    for status, name, msg in rows:
        print(f"{status:5} {name}: {msg}")
    print("\nJobs that would run:")
    print("\n".join(jobs_report(env)))
    blocks = sum(1 for r in rows if r[0] == "BLOCK")
    warns = sum(1 for r in rows if r[0] == "WARN")
    print(f"\n{blocks} BLOCK, {warns} WARN -> {'NOT READY' if blocks else 'no blockers'}")
    return 1 if blocks else 0


def _safe_main() -> int:
    try:
        return main()
    except SystemExit:
        raise
    except Exception:  # never show a traceback: it could carry data
        print("preflight failed unexpectedly (no details printed on purpose)", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(_safe_main())
