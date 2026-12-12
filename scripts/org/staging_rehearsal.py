#!/usr/bin/env python3
"""Go-live rehearsal: run the runbook checks in order, write a PASS/FAIL table to a file.

    python3 scripts/org/staging_rehearsal.py [--out /tmp/ac-rehearsal.md] [--dry-run]
        [--health-url http://localhost:9000/health] [--timeout 600]

Local only: the health URL must be localhost/127.0.0.1/::1 and every command runs
with a local environment (no live Stripe: STRIPE_* live keys are refused). Order:
env preflight, migrations, health probe, seed, checkout smoke (mocked Stripe spec).
A failed step does not stop later steps; steps that depend on it are marked SKIP.
Exit code 0 only if every step passes. Standard library only (scripts/ rule).
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BACKEND = os.path.join(ROOT, "apps", "backend")
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
REQUIRED_ENV = ["DATABASE_URL", "JWT_SECRET", "COOKIE_SECRET"]
# Live-key prefixes are assembled so this file never contains a literal key.
LIVE_PREFIXES = ("sk_" + "live_", "rk_" + "live_")

MIGRATE_CMD = ["pnpm", "--dir", BACKEND, "db:migrate"]
SEED_CMD = ["pnpm", "--dir", BACKEND, "seed:demo"]
SMOKE_CMD = ["pnpm", "--dir", BACKEND, "test:integration:http", "--", "checkout.spec.ts"]


def check_env(env: dict[str, str]) -> tuple[bool, str]:
    missing = [k for k in REQUIRED_ENV if not env.get(k)]
    if missing:
        return False, "missing: " + ",".join(missing)
    for key, value in env.items():
        if key.startswith("STRIPE_") and value.startswith(LIVE_PREFIXES):
            return False, f"live Stripe key refused in {key}"
    return True, "required variables set, no live Stripe key"


def check_health(url: str, timeout: float = 10.0) -> tuple[bool, str]:
    host = urllib.parse.urlparse(url).hostname
    if host not in LOCAL_HOSTS:
        return False, f"refused non-local host {host}"
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:  # noqa: S310 (local only)
            return resp.status == 200, f"HTTP {resp.status}"
    except Exception as exc:  # noqa: BLE001
        return False, f"{type(exc).__name__}: {exc}"


def run_cmd(argv: list[str], timeout: int, runner=subprocess.run) -> tuple[bool, str]:
    try:
        proc = runner(argv, capture_output=True, text=True, timeout=timeout, cwd=ROOT)
    except Exception as exc:  # noqa: BLE001
        return False, f"{type(exc).__name__}: {exc}"
    tail = (proc.stdout or "").strip().splitlines()[-1:] or [""]
    return proc.returncode == 0, f"rc={proc.returncode} {tail[0][:80]}"


def rehearse(env: dict[str, str], health_url: str, timeout: int, dry_run: bool = False,
             runner=subprocess.run, health=check_health) -> list[tuple[str, str, str]]:
    """Return rows (step, PASS|FAIL|SKIP, detail)."""
    rows: list[tuple[str, str, str]] = []
    ok, detail = check_env(env)
    rows.append(("env preflight", "PASS" if ok else "FAIL", detail))
    steps = [
        ("migrations", lambda: run_cmd(MIGRATE_CMD, timeout, runner)),
        ("health probe", lambda: health(health_url)),
        ("seed", lambda: run_cmd(SEED_CMD, timeout, runner)),
        ("checkout smoke (mocked Stripe)", lambda: run_cmd(SMOKE_CMD, timeout, runner)),
    ]
    blocked = not ok
    for name, fn in steps:
        if blocked:
            rows.append((name, "SKIP", "blocked by earlier failure"))
            continue
        if dry_run:
            rows.append((name, "SKIP", "dry run"))
            continue
        ok, detail = fn()
        rows.append((name, "PASS" if ok else "FAIL", detail))
        blocked = not ok
    return rows


def render(rows: list[tuple[str, str, str]]) -> str:
    lines = ["| Step | Result | Detail |", "|---|---|---|"]
    lines += [f"| {s} | {r} | {d.replace('|', '/')} |" for s, r, d in rows]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", default="/tmp/ac-rehearsal.md")
    ap.add_argument("--health-url", default="http://localhost:9000/health")
    ap.add_argument("--timeout", type=int, default=600)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args(argv)
    rows = rehearse(dict(os.environ), args.health_url, args.timeout, args.dry_run)
    table = render(rows)
    with open(args.out, "w", encoding="utf-8") as fh:
        fh.write(table)
    print(f"rehearsal table: {args.out}; " + ", ".join(f"{s}={r}" for s, r, _ in rows))
    return 0 if all(r == "PASS" for _, r, _ in rows) else 1


if __name__ == "__main__":
    sys.exit(main())
