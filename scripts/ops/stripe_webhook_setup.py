#!/usr/bin/env python3
"""Create or update the Stripe webhook endpoint (B162-01). Stdlib only.

The event list is read from the backend source, never typed here: every
`export const <NAME>_EVENT_TYPES = [...]` array in the Stripe module
(apps/backend/src/modules/stripe-checkout/*.ts, tests excluded) is what the
webhook handles, so a new handled event is subscribed without editing this
script (scripts/tests/test_stripe_webhook_setup.py fails on drift).

Safety:
- Dry run by default: prints the plan and changes nothing. `--apply` writes.
- The key is read from an environment variable (default STRIPE_TEST_SECRET_KEY),
  never from the command line, and is never printed.
- Test mode only: a live key (sk_live_/rk_live_) is refused unless `--live` is
  given; `--live` with a test key is refused too.
- Idempotent: an endpoint with the same URL is updated in place (events,
  enabled) and left alone when it already matches; a new one is created only
  when none exists.
- Stripe returns the signing secret only when it creates an endpoint. It is
  written to `--secret-out` (mode 0600, never overwrites) and not printed;
  the operator copies it into STRIPE_WEBHOOK_SECRET. `--apply` refuses to
  create an endpoint without `--secret-out`.

Usage:
  STRIPE_TEST_SECRET_KEY=... stripe_webhook_setup.py --backend-url https://api.example.com
  ... --apply --secret-out /secure/path/stripe-webhook-secret
  stripe_webhook_setup.py --list-events
Exit codes: 0 ok (or nothing to do), 1 refused or Stripe error, 2 usage error.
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

ROOT = Path(__file__).resolve().parents[2]
STRIPE_MODULE = ROOT / "apps/backend/src/modules/stripe-checkout"
GUARD_FILE = ROOT / "apps/backend/src/api/guards/stripe-webhook.ts"
SECRET_ENV = "STRIPE_WEBHOOK_SECRET"
DEFAULT_KEY_ENV = "STRIPE_TEST_SECRET_KEY"
API_BASE = "https://api.stripe.com"
DESCRIPTION = "AutoCommerce backend (managed by scripts/ops/stripe_webhook_setup.py)"

# Needed before launch (owner to-do: refund.failed + charge.refund.updated).
# Their handler arrives with PR 131 (refund-events.ts); until it is merged the
# script refuses --apply unless --allow-missing is given.
LAUNCH_REQUIRED = (
    "checkout.session.completed",
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "checkout.session.expired",
    "charge.dispute.created",
    "charge.dispute.closed",
    "charge.dispute.funds_withdrawn",
    "charge.dispute.funds_reinstated",
    "refund.failed",
    "charge.refund.updated",
)

ARRAY_RE = re.compile(
    r"export\s+const\s+([A-Z][A-Z0-9_]*_EVENT_TYPES)\s*=\s*\[(.*?)\]", re.S
)
STRING_RE = re.compile(r"""["']([a-z_]+(?:\.[a-z_]+)+)["']""")
EVENT_NAME_RE = re.compile(r"^[a-z_]+(\.[a-z_]+)+$")
LIVE_RE = re.compile(r"^(sk|rk)_live_")
TEST_RE = re.compile(r"^(sk|rk)_test_")


class Refused(Exception):
    pass


def _strip_comments(src: str) -> str:
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    return re.sub(r"//[^\n]*", "", src)


def handler_files(module_dir: Path = STRIPE_MODULE) -> list[Path]:
    return sorted(
        p for p in module_dir.glob("*.ts") if not p.name.endswith((".spec.ts", ".d.ts"))
    )


def handled_event_arrays(module_dir: Path = STRIPE_MODULE) -> dict[str, list[str]]:
    """`{ "path:NAME": [event, ...] }` for every *_EVENT_TYPES export."""
    out: dict[str, list[str]] = {}
    for path in handler_files(module_dir):
        src = _strip_comments(path.read_text(encoding="utf-8"))
        for name, body in ARRAY_RE.findall(src):
            out[f"{path.name}:{name}"] = STRING_RE.findall(body)
    return out


def handled_events(module_dir: Path = STRIPE_MODULE) -> list[str]:
    events = sorted({e for arr in handled_event_arrays(module_dir).values() for e in arr})
    for e in events:
        if not EVENT_NAME_RE.match(e):
            raise Refused(f"unexpected event name in source: {e}")
    return events


def check_key(key: str, live: bool) -> None:
    if not key:
        raise Refused("Stripe key variable is empty or unset")
    if LIVE_RE.match(key):
        if not live:
            raise Refused("live key refused: pass --live only with an owner decision (D-020)")
        return
    if not TEST_RE.match(key):
        raise Refused("key is not a Stripe secret or restricted key")
    if live:
        raise Refused("--live given with a test key")


def endpoint_url(backend_url: str, path: str) -> str:
    u = urllib.parse.urlsplit(backend_url.rstrip("/"))
    local = u.hostname in ("localhost", "127.0.0.1")
    if u.scheme != "https" and not (u.scheme == "http" and local):
        raise Refused("backend URL must be https (http only for localhost)")
    if not u.hostname or u.query or u.fragment:
        raise Refused("backend URL must be a plain origin like https://api.example.com")
    return f"{u.scheme}://{u.netloc}{u.path}{path}"


def webhook_path(guard: Path = GUARD_FILE) -> str:
    src = guard.read_text(encoding="utf-8")
    m = re.search(r"STRIPE_WEBHOOK_PATH\s*=\s*[\"']([^\"']+)[\"']", src)
    if not m:
        raise Refused("STRIPE_WEBHOOK_PATH not found in the webhook guard")
    return m.group(1)


class Stripe:
    """Minimal form-encoded client for /v1/webhook_endpoints."""

    def __init__(self, key: str, base: str = API_BASE, api_version: str | None = None):
        self._key = key
        self._base = base.rstrip("/")
        self._version = api_version

    def _call(self, method: str, path: str, form: list[tuple[str, str]] | None = None) -> dict:
        data = urllib.parse.urlencode(form).encode() if form is not None else None
        req = urllib.request.Request(self._base + path, data=data, method=method)
        req.add_header("Authorization", f"Bearer {self._key}")
        if data is not None:
            req.add_header("Content-Type", "application/x-www-form-urlencoded")
        if self._version:
            req.add_header("Stripe-Version", self._version)
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode())
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read().decode()).get("error", {}).get("message", "")
            except Exception:
                msg = ""
            # Stripe error messages never echo the full key; keep them short.
            raise Refused(f"Stripe {method} {path} -> HTTP {e.code} {msg[:160]}") from None
        except urllib.error.URLError as e:
            raise Refused(f"Stripe unreachable: {e.reason}") from None

    def list_endpoints(self) -> list[dict]:
        out, after = [], None
        while True:
            q = "?limit=100" + (f"&starting_after={after}" if after else "")
            page = self._call("GET", "/v1/webhook_endpoints" + q)
            out.extend(page.get("data", []))
            if not page.get("has_more") or not page.get("data"):
                return out
            after = page["data"][-1]["id"]

    def create(self, url: str, events: list[str]) -> dict:
        form = [("url", url), ("description", DESCRIPTION)]
        form += [("enabled_events[]", e) for e in events]
        if self._version:
            form.append(("api_version", self._version))
        return self._call("POST", "/v1/webhook_endpoints", form)

    def update(self, endpoint_id: str, events: list[str]) -> dict:
        form = [("disabled", "false"), ("description", DESCRIPTION)]
        form += [("enabled_events[]", e) for e in events]
        return self._call("POST", f"/v1/webhook_endpoints/{urllib.parse.quote(endpoint_id)}", form)


def plan(existing: list[dict], url: str, events: list[str]) -> tuple[str, dict | None]:
    """('create'|'update'|'noop', endpoint). Several matches are refused."""
    same = [e for e in existing if e.get("url") == url]
    if len(same) > 1:
        raise Refused(f"{len(same)} endpoints already use this URL; delete the extras in the dashboard")
    if not same:
        return "create", None
    ep = same[0]
    current = sorted(ep.get("enabled_events") or [])
    if current == sorted(events) and ep.get("status") == "enabled":
        return "noop", ep
    return "update", ep


def write_secret(path: Path, secret: str) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(secret + "\n")


def run(argv: list[str], env: dict[str, str] | None = None, out=sys.stdout) -> int:
    env = os.environ if env is None else env
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--backend-url", help="public backend origin, e.g. https://api.example.com")
    ap.add_argument("--apply", action="store_true", help="write to Stripe (default: dry run)")
    ap.add_argument("--live", action="store_true", help="allow a live key (owner decision only)")
    ap.add_argument("--key-env", default=DEFAULT_KEY_ENV, help="env var holding the key")
    ap.add_argument("--secret-out", type=Path, help="file for a new endpoint's signing secret")
    ap.add_argument("--api-version", help="Stripe API version to pin on a new endpoint")
    ap.add_argument("--allow-missing", action="store_true",
                    help="apply even if a launch-required event has no handler yet")
    ap.add_argument("--list-events", action="store_true", help="print handled events and exit")
    ap.add_argument("--api-base", default=API_BASE, help=argparse.SUPPRESS)
    try:
        a = ap.parse_args(argv)
    except SystemExit as e:
        return int(e.code or 0) and 2

    def say(line: str) -> None:
        print(line, file=out)

    try:
        events = handled_events()
        if a.list_events:
            for e in events:
                say(e)
            return 0
        if not a.backend_url:
            say("usage error: --backend-url is required")
            return 2
        base = urllib.parse.urlsplit(a.api_base)
        if a.api_base != API_BASE and base.hostname not in ("localhost", "127.0.0.1"):
            raise Refused("--api-base may only point at a local fixture")
        url = endpoint_url(a.backend_url, webhook_path())
        missing = [e for e in LAUNCH_REQUIRED if e not in events]
        say(f"mode={'APPLY' if a.apply else 'DRY-RUN'} url={url}")
        say(f"events={','.join(events)}")
        if missing:
            say(f"WARN launch-required events without a handler: {','.join(missing)}")
            if a.apply and not a.allow_missing:
                raise Refused("merge the handler first (PR 131) or pass --allow-missing")
        key = env.get(a.key_env, "")
        if not key and not a.apply:
            say(f"no key in {a.key_env}: plan only, Stripe not contacted")
            return 0
        check_key(key, a.live)
        client = Stripe(key, a.api_base, a.api_version)
        action, ep = plan(client.list_endpoints(), url, events)
        say(f"plan={action}" + (f" endpoint={ep['id']}" if ep else ""))
        if action == "noop" or not a.apply:
            if action == "create" and not a.apply:
                say(f"after --apply: store the signing secret in {SECRET_ENV}")
            return 0
        if action == "update":
            client.update(ep["id"], events)
            say(f"updated endpoint={ep['id']}; {SECRET_ENV} is unchanged")
            return 0
        if not a.secret_out:
            raise Refused("creating an endpoint needs --secret-out (Stripe shows the secret only once)")
        if a.secret_out.exists():
            raise Refused(f"{a.secret_out} exists; refusing to overwrite")
        created = client.create(url, events)
        secret = created.get("secret") or ""
        if not secret.startswith("whsec_"):
            raise Refused(f"endpoint {created.get('id')} created but no signing secret returned")
        write_secret(a.secret_out, secret)
        say(f"created endpoint={created.get('id')}; signing secret written to {a.secret_out}")
        say(f"next: set {SECRET_ENV} on the backend from that file, then delete the file")
        return 0
    except Refused as e:
        say(f"REFUSED {e}")
        return 1


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
