#!/usr/bin/env python3
"""Go-live check: every gate, one GO / NO-GO table, one approval step (B162-06).

Runs each gate automatically and prints one table. A NO-GO row carries a
one-line fix and, where the fix is a script we ship, the exact command.
Runbook: docs/operations/go-live.md.

  python3 -I scripts/ops/go_live_check.py --env-file apps/backend/.env.production \\
      --backend-url https://api.example.com --drill-report drill.json [--backend-log app.log] \\
      [--json go-live.json]

Gates: preflight, secrets, legal_seller, live_guard, webhook_events, smoke,
ledger_recon, backup_drill, alerts. A gate whose script is not on this branch
yet is NO-GO with the branch that brings it; a gate that cannot run is NO-GO,
never GO.

The only human step is a typed approval. When every gate is GO the script
prints the prepared command; run with `--approve "GO LIVE <store ids>"` it
re-checks every gate and writes the live switches to a NEW file (0600, never
overwrites) and prints the commands that apply them. It never changes a
running system, never calls Stripe in live mode and never prints a secret.

Admin credentials for the backend gates come from the environment
(SMOKE_ADMIN_EMAIL, SMOKE_ADMIN_PASSWORD), as for smoke.py.
Exit: 0 all GO, 1 any NO-GO or refused approval, 2 usage error.
Python 3.11+ standard library only.
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
import launch_probe  # noqa: E402
import preflight as pf  # noqa: E402

PROBE_JOBS = tuple(launch_probe.JOB_MAX_AGE)

GUARD_TS = ROOT / "apps/backend/src/modules/stripe-checkout/guard.ts"
DRILL_MAX_AGE_DAYS = 30
APPROVE_RE = re.compile(r"^GO LIVE (acstore_[A-Za-z0-9_]+(?:,acstore_[A-Za-z0-9_]+)*)$")
# Branches that bring a gate's script while it is not on main.
SCRIPT_SOURCES = {
    "smoke.py": "task/B161-05-smoke (B161-05)",
    "legal_seller_check.py": "task/B162-03-legal-seller-template (B162-03)",
    "gen_secrets.py": "task/B162-02-secrets-gen (B162-02)",
    "stripe_webhook_setup.py": "task/B162-01-stripe-webhook-setup (B162-01)",
}


@dataclass
class Gate:
    name: str
    go: bool
    detail: str
    fix: str = ""


def py(script: str, *args: str) -> list[str]:
    return [sys.executable, "-I", str(HERE / script), *args]


def cmd_text(script: str, *args: str) -> str:
    return " ".join(["python3 -I", f"scripts/ops/{script}", *args])


def missing_script(name: str, script: str) -> Gate | None:
    if (HERE / script).exists():
        return None
    src = SCRIPT_SOURCES.get(script, "its branch")
    return Gate(name, False, f"{script} not on this branch", f"merge {src}")


def run_script(argv: list[str], log_dir: Path, tag: str, stdin: str | None = None,
               env: dict[str, str] | None = None) -> tuple[int, list[str]]:
    """Run a gate script; full output goes to a log file, lines come back."""
    p = subprocess.run(argv, input=stdin, capture_output=True, text=True, timeout=900,
                       env=env, cwd=ROOT)
    out = (p.stdout or "") + (p.stderr or "")
    (log_dir / f"{tag}.log").write_text(out, encoding="utf-8")
    return p.returncode, [ln for ln in out.splitlines() if ln.strip()]


def first(lines: list[str], pattern: str, default: str) -> str:
    rx = re.compile(pattern)
    for ln in lines:
        if rx.search(ln):
            return ln.strip()[:160]
    return default


# ---------------------------------------------------------------- env gates

def gate_preflight(env_file: Path, log_dir: Path) -> Gate:
    code, lines = run_script(py("preflight.py", str(env_file)), log_dir, "preflight")
    if code == 0:
        return Gate("preflight", True, "no BLOCK")
    n = sum(1 for ln in lines if "BLOCK" in ln)
    return Gate("preflight", False, f"{n} BLOCK line(s): " + first(lines, "BLOCK", f"exit {code}"),
                f"fix the BLOCK lines, re-run: {cmd_text('preflight.py', str(env_file))}")


def secret_names() -> list[str]:
    return [s[0] for s in pf.SPECS if s[2] and s[1] in ("secret", "webhook", "stripe")
            and "branch:" not in s[4]]


def gate_secrets(env: dict[str, str]) -> Gate:
    missing = [n for n in secret_names() if not env.get(n, "").strip()]
    if not missing:
        return Gate("secrets", True, f"{len(secret_names())} required secrets set")
    fix = "generate the missing ones: " + cmd_text("gen_secrets.py", "--out", "<new file>")
    if not (HERE / "gen_secrets.py").exists():
        fix = f"merge {SCRIPT_SOURCES['gen_secrets.py']}, then " + fix
    stripe = [n for n in missing if n.startswith("STRIPE_")]
    if stripe:
        fix += "; STRIPE_WEBHOOK_SECRET comes from stripe_webhook_setup.py --apply --secret-out"
    return Gate("secrets", False, "missing: " + ",".join(missing), fix)


def gate_legal(env_file: Path, log_dir: Path) -> Gate:
    m = missing_script("legal_seller", "legal_seller_check.py")
    if m:
        return m
    code, lines = run_script(py("legal_seller_check.py", str(env_file)), log_dir, "legal_seller")
    if code == 0:
        return Gate("legal_seller", True, "LEGAL_SELLER_* complete")
    return Gate("legal_seller", False, f"{len(lines)} problem(s): " + first(lines, "LEGAL", f"exit {code}"),
                "fill docs/operations/legal-seller.template.env fields, re-run: "
                + cmd_text("legal_seller_check.py", str(env_file)))


def gate_live_guard(guard: Path = GUARD_TS) -> Gate:
    src = guard.read_text(encoding="utf-8") if guard.exists() else ""
    if "AC_ALLOW_LIVE_PAYMENTS" in src and "AC_LIVE_PAYMENT_STORES" in src:
        return Gate("live_guard", True, "per-store live policy present")
    return Gate("live_guard", False, "backend refuses every live key (D-020, no live policy code)",
                "owner decision superseding D-020, then merge task/B115-02 13af225d (IR-101 + B119-10 fix)")


# ------------------------------------------------------------ stripe gate

def gate_webhook(env: dict[str, str], backend_url: str | None, api_base: str | None) -> Gate:
    m = missing_script("webhook_events", "stripe_webhook_setup.py")
    if m:
        return m
    if not backend_url:
        return Gate("webhook_events", False, "not run: no --backend-url", "pass --backend-url")
    import stripe_webhook_setup as sws
    argv = ["--backend-url", backend_url, "--key-env", "STRIPE_TEST_SECRET_KEY"]
    if api_base:
        argv += ["--api-base", api_base]
    out = io.StringIO()
    code = sws.run(argv, env={"STRIPE_TEST_SECRET_KEY": env.get("STRIPE_TEST_SECRET_KEY", "")}, out=out)
    lines = out.getvalue().splitlines()
    fix_cmd = cmd_text("stripe_webhook_setup.py", "--backend-url", backend_url,
                       "--apply", "--secret-out", "<file>")
    warn = first(lines, r"^WARN", "")
    if code != 0:
        return Gate("webhook_events", False, first(lines, "REFUSED", f"exit {code}"), fix_cmd)
    if any(ln.startswith("no key") for ln in lines):
        return Gate("webhook_events", False, "not run: STRIPE_TEST_SECRET_KEY empty", "set it, re-run")
    if warn:
        return Gate("webhook_events", False, warn[5:], "merge PR 131 (refund event handler), then " + fix_cmd)
    plan = first(lines, r"^plan=", "plan=?")
    if plan.startswith("plan=noop"):
        return Gate("webhook_events", True, "endpoint subscribes every handled event")
    return Gate("webhook_events", False, f"Stripe endpoint drift ({plan})", fix_cmd)


# ----------------------------------------------------------- backend gates

class Backend:
    def __init__(self, base: str, timeout: float = 20.0):
        self.base = base.rstrip("/")
        self.timeout = timeout
        self.token: str | None = None

    def call(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("Accept", "application/json")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        if self.token:
            req.add_header("Authorization", f"Bearer {self.token}")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                raw = r.read()
                body = json.loads(raw) if raw else {}
                return r.status, (body if isinstance(body, dict) else {})
        except urllib.error.HTTPError as e:
            return e.code, {}
        except (urllib.error.URLError, TimeoutError, OSError):
            return 0, {}
        except ValueError:
            return 0, {}

    def login(self, email: str, password: str) -> bool:
        s, b = self.call("POST", "/auth/user/emailpass", {"email": email, "password": password})
        self.token = b.get("token") if s == 200 else None
        return bool(self.token)


# Every exception status the service counts as unresolved (not resolved/dismissed).
UNRESOLVED_STATUSES = ("open", "in_progress", "waiting_approval")
MONEY_KINDS = ("reconciliation_discrepancy", "refund_failed", "payment_uncertain")
UNREADABLE = "response unreadable"


def count_of(body: dict) -> int | None:
    """The response's `count` when it is a non-negative integer, else None (fail closed)."""
    c = body.get("count") if isinstance(body, dict) else None
    if isinstance(c, bool) or not isinstance(c, int) or c < 0:
        return None
    return c


def store_ids(be: Backend) -> tuple[list[str] | None, str]:
    """Store ids from GET /admin/ac/stores; None with a reason when unusable."""
    s, b = be.call("GET", "/admin/ac/stores")
    if s != 200:
        return None, f"GET /admin/ac/stores -> {s}"
    stores = b.get("stores") if isinstance(b, dict) else None
    if not isinstance(stores, list):
        return None, f"stores: {UNREADABLE}"
    ids = [st.get("id") for st in stores if isinstance(st, dict)]
    if len(ids) != len(stores) or not all(isinstance(i, str) and i for i in ids):
        return None, f"stores: {UNREADABLE}"
    if not ids:
        return None, "no stores"
    return ids, ""


def gate_ledger_recon(be: Backend | None) -> Gate:
    if be is None:
        return Gate("ledger_recon", False, "not run: no backend or admin login",
                    "pass --backend-url and set SMOKE_ADMIN_EMAIL/SMOKE_ADMIN_PASSWORD")
    ids, why = store_ids(be)
    if ids is None:
        return Gate("ledger_recon", False, why, "check backend, admin login and that the stores exist")
    open_by_kind = {k: 0 for k in MONEY_KINDS}
    for store_id in ids:
        sid = urllib.parse.quote(store_id)
        for kind in MONEY_KINDS:
            for status in UNRESOLVED_STATUSES:
                s, r = be.call("GET", f"/admin/ac/exceptions?store_id={sid}&status={status}&kind={kind}&limit=1")
                if s != 200:
                    return Gate("ledger_recon", False, f"exceptions query -> {s}", "check backend")
                n = count_of(r)
                if n is None:
                    return Gate("ledger_recon", False, f"exceptions: {UNREADABLE}", "check backend version")
                open_by_kind[kind] += n
    bad = {k: v for k, v in open_by_kind.items() if v}
    if not bad:
        return Gate("ledger_recon", True, f"{len(ids)} store(s), no unresolved money exceptions")
    detail = ",".join(f"{k}={v}" for k, v in bad.items())
    return Gate("ledger_recon", False, "unresolved: " + detail,
                "resolve them in the admin exceptions queue (runbook: docs/operations/go-live.md section 3)")


def gate_alerts(be: Backend | None, backend_log: Path | None, log_dir: Path,
                jobs: list[str] | None = None, no_backend_log: bool = False) -> Gate:
    if be is None:
        return Gate("alerts", False, "not run: no backend or admin login",
                    "pass --backend-url and set SMOKE_ADMIN_EMAIL/SMOKE_ADMIN_PASSWORD")
    hs, _ = be.call("GET", "/health")
    s, b = be.call("GET", "/admin/ac/alerts")
    if s != 200:
        return Gate("alerts", False, f"GET /admin/ac/alerts -> {s}", "check backend and admin login")
    firing = count_of(b)
    if firing is None:
        return Gate("alerts", False, f"alerts: {UNREADABLE}", "check backend version")
    if backend_log is None:
        why = "launch probe not run (--no-backend-log)" if no_backend_log else "no --backend-log"
        return Gate("alerts", False, why,
                    "pass --backend-log <recent backend log> and --probe-job for each job: "
                    + " ".join(f"--probe-job {j}=<minutes>" for j in PROBE_JOBS))
    if not backend_log.exists():
        return Gate("alerts", False, f"{backend_log} not found", "pass a readable --backend-log")
    given = {j.split("=", 1)[0] for j in (jobs or [])}
    missing_jobs = [j for j in PROBE_JOBS if j not in given]
    if missing_jobs:
        return Gate("alerts", False, "no last-run age for: " + ",".join(missing_jobs),
                    " ".join(f"--probe-job {j}=<minutes>" for j in missing_jobs))
    code, lines = run_script(py("launch_probe.py", "--health", "ok" if hs == 200 else "fail",
                                *[x for j in (jobs or []) for x in ("--job", j)]),
                             log_dir, "launch_probe",
                             stdin=backend_log.read_text(encoding="utf-8", errors="replace"))
    if code != 0:
        return Gate("alerts", False, f"probe: {len(lines)} rule(s), " + (lines[0] if lines else ""),
                    "follow docs/operations/launch-week-alerts.md for each rule; "
                    "pass each job's last-run age with --probe-job NAME=MINUTES")
    probe = f"probe quiet ({len(jobs or [])} job ages)"
    if hs != 200:
        return Gate("alerts", False, f"/health -> {hs}", "start the backend")
    if firing:
        return Gate("alerts", False, f"{firing} active alert(s)", "clear them (admin alerts banner)")
    return Gate("alerts", True, f"no active alerts; {probe}")


def gate_smoke(backend_url: str | None, log_dir: Path) -> Gate:
    m = missing_script("smoke", "smoke.py")
    if m:
        return m
    if not backend_url:
        return Gate("smoke", False, "not run: no --backend-url", "pass --backend-url")
    code, lines = run_script(py("smoke.py", "--base-url", backend_url), log_dir, "smoke")
    if code == 0:
        return Gate("smoke", True, "post-deploy smoke passed")
    return Gate("smoke", False, first(lines, r"FAIL|fail", f"exit {code}"),
                "fix, re-run: " + cmd_text("smoke.py", "--base-url", backend_url))


# --------------------------------------------------------------- drill gate

def gate_drill(report: Path | None, now: dt.datetime, max_days: int = DRILL_MAX_AGE_DAYS) -> Gate:
    fix = ("run the drill on a sandbox copy: "
           + cmd_text("restore_test.py", "drill", "--db", "ac_restore_golive", "--report", "drill.json"))
    if report is None or not report.exists():
        return Gate("backup_drill", False, "no drill report", fix)
    try:
        r = json.loads(report.read_text(encoding="utf-8"))
        started = dt.datetime.strptime(r["started_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
    except (ValueError, KeyError, TypeError):
        return Gate("backup_drill", False, "drill report unreadable", fix)
    age = (now - started).total_seconds() / 86400
    if r.get("ok") is not True:
        return Gate("backup_drill", False, "last drill failed", fix)
    if age > max_days or age < -1:
        return Gate("backup_drill", False, f"last drill {age:.0f} days old (max {max_days})", fix)
    return Gate("backup_drill", True, f"passed {age:.1f} days ago")


# ------------------------------------------------------------------- output

def table(gates: list[Gate]) -> str:
    w = max(len(g.name) for g in gates)
    rows = [f"{'GATE'.ljust(w)}  RESULT  DETAIL", "-" * (w + 40)]
    for g in gates:
        rows.append(f"{g.name.ljust(w)}  {'GO   ' if g.go else 'NO-GO'}   {g.detail}")
        if not g.go and g.fix:
            rows.append(f"{' ' * w}          fix: {g.fix}")
    verdict = "GO" if all(g.go for g in gates) else f"NO-GO ({sum(not g.go for g in gates)} gate(s))"
    rows.append(f"VERDICT: {verdict}")
    return "\n".join(rows)


LIVE_SWITCHES = ("AC_ALLOW_LIVE_PAYMENTS", "AC_LIVE_PAYMENT_STORES", "NODE_ENV", "AC_ENVIRONMENT")


def write_switches(path: Path, stores: str) -> None:
    body = (
        "# Live switches prepared by go_live_check.py after the owner's typed approval.\n"
        "# Add these to the production env file together with the live Stripe key and\n"
        "# the live webhook secret (docs/operations/go-live.md section 4).\n"
        "AC_ALLOW_LIVE_PAYMENTS=true\n"
        f"AC_LIVE_PAYMENT_STORES={stores}\n"
        "NODE_ENV=production\n"
        "AC_ENVIRONMENT=production\n"
    )
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(body)


def next_commands(env_file: Path, backend_url: str, out: Path) -> list[str]:
    return [
        "1. In the Stripe dashboard (live mode) copy the live secret key into STRIPE_LIVE_SECRET_KEY in your shell.",
        "2. " + cmd_text("stripe_webhook_setup.py", "--live", "--key-env", "STRIPE_LIVE_SECRET_KEY",
                         "--backend-url", backend_url, "--apply", "--secret-out", "live-whsec"),
        f"3. Into {env_file}: the lines of {out}, STRIPE_TEST_SECRET_KEY=<live key>, "
        "STRIPE_WEBHOOK_SECRET=<content of live-whsec>; then delete live-whsec.",
        "4. " + cmd_text("preflight.py", str(env_file), "--owner-approved-live"),
        "5. Restart backend and worker with that file (staging-runbook.md), then "
        + cmd_text("smoke.py", "--base-url", backend_url),
    ]


def main(argv: list[str] | None = None, now: dt.datetime | None = None) -> int:
    ap = argparse.ArgumentParser(description="Go-live check: GO / NO-GO table")
    ap.add_argument("--env-file", type=Path, required=True)
    ap.add_argument("--backend-url")
    ap.add_argument("--drill-report", type=Path)
    ap.add_argument("--backend-log", type=Path)
    ap.add_argument("--no-backend-log", action="store_true",
                    help="state that no backend log is available (the alerts gate stays NO-GO)")
    ap.add_argument("--probe-job", action="append", default=[], metavar="NAME=MINUTES",
                    help="last-run age of a scheduled job, passed to launch_probe.py")
    ap.add_argument("--max-drill-age-days", type=int, default=DRILL_MAX_AGE_DAYS)
    ap.add_argument("--json", type=Path, help="also write the gates as JSON (launch_status input)")
    ap.add_argument("--log-dir", type=Path, help="where gate script output goes (default: temp dir)")
    ap.add_argument("--approve", help='typed approval, exactly "GO LIVE acstore_a[,acstore_b]"')
    ap.add_argument("--switches-out", type=Path, default=Path("go-live.switches.env"))
    ap.add_argument("--skip-smoke", action="store_true", help="smoke becomes NO-GO (not run)")
    ap.add_argument("--stripe-api-base", help=argparse.SUPPRESS)
    try:
        a = ap.parse_args(argv)
    except SystemExit as e:
        return 0 if e.code == 0 else 2
    now = now or dt.datetime.now(dt.timezone.utc)
    if a.backend_url:
        u = urllib.parse.urlsplit(a.backend_url)
        if u.scheme != "https" and not (u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1")):
            print("usage error: --backend-url must be https (http only for localhost)")
            return 2

    approve_stores = None
    if a.approve is not None:
        m = APPROVE_RE.match(a.approve)
        if not m:
            print('REFUSED approval must be typed exactly: GO LIVE acstore_<id>[,acstore_<id>...]')
            return 1
        approve_stores = m.group(1)
        if a.switches_out.exists():
            print(f"REFUSED {a.switches_out} exists; refusing to overwrite")
            return 1
    try:
        env = pf.parse_env(a.env_file.read_text(encoding="utf-8"))
    except OSError:
        print(f"usage error: cannot read {a.env_file}")
        return 2

    log_dir = a.log_dir or Path(tempfile.mkdtemp(prefix="ac-go-live-"))
    log_dir.mkdir(parents=True, exist_ok=True)

    be = None
    if a.backend_url:
        email, pw = os.environ.get("SMOKE_ADMIN_EMAIL"), os.environ.get("SMOKE_ADMIN_PASSWORD")
        cand = Backend(a.backend_url)
        if email and pw and cand.login(email, pw):
            be = cand

    gates = [
        gate_preflight(a.env_file, log_dir),
        gate_secrets(env),
        gate_legal(a.env_file, log_dir),
        gate_live_guard(),
        gate_webhook(env, a.backend_url, a.stripe_api_base),
        Gate("smoke", False, "skipped (--skip-smoke)", "run without --skip-smoke")
        if a.skip_smoke else gate_smoke(a.backend_url, log_dir),
        gate_ledger_recon(be),
        gate_drill(a.drill_report, now, a.max_drill_age_days),
        gate_alerts(be, a.backend_log, log_dir, a.probe_job, a.no_backend_log),
    ]
    print(table(gates))
    print(f"logs: {log_dir}")
    all_go = all(g.go for g in gates)
    if a.json:
        a.json.write_text(json.dumps({"generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
                                      "verdict": "GO" if all_go else "NO-GO",
                                      "gates": [asdict(g) for g in gates]}, indent=2) + "\n",
                          encoding="utf-8")
    if not all_go:
        if approve_stores:
            print("REFUSED approval: not every gate is GO; nothing written")
        return 1
    if approve_stores is None:
        print("\nOWNER STEP (the only one): to approve live payments, run")
        print("  " + cmd_text("go_live_check.py", *(argv or sys.argv[1:]),
                              "--approve", '"GO LIVE <acstore ids, comma separated>"'))
        return 0
    known, why = store_ids(be) if be is not None else (None, "no admin login")
    unknown = [i for i in approve_stores.split(",") if known is None or i not in known]
    if unknown:
        print(f"REFUSED approval: store id(s) not in GET /admin/ac/stores: {','.join(unknown)}"
              + (f" ({why})" if known is None else "") + "; nothing written")
        return 1
    write_switches(a.switches_out, approve_stores)
    print(f"\nAPPROVED for {approve_stores}. Switches written to {a.switches_out} (not applied). Next:")
    for ln in next_commands(a.env_file, a.backend_url or "<backend url>", a.switches_out):
        print("  " + ln)
    return 0


if __name__ == "__main__":
    sys.exit(main())
