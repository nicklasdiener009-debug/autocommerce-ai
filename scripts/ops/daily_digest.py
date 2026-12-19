#!/usr/bin/env python3
"""Daily ops digest (B166-03): one markdown file plus one GREEN/YELLOW/RED line.

Read-only. The only network call is GET against the local backend admin API
(loopback hosts only). Everything else comes from local files the operator
points at. A source that cannot be read is reported as UNKNOWN and makes the
verdict at least YELLOW: silence is never green. Stdlib only.

Usage: daily-digest --out digest.md [--api http://127.0.0.1:9000]
           [--token-env AC_ADMIN_TOKEN] [--store-id ID] [--log-file F]
           [--recon-file F] [--backup-dir D] [--oss-sales-eur N]
Prints `GREEN|YELLOW|RED` and writes the same line to <out>.status.
Exit code: 0 GREEN, 1 YELLOW, 2 RED.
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
from datetime import datetime, timezone
from pathlib import Path

GREEN, YELLOW, RED = "GREEN", "YELLOW", "RED"
RANK = {GREEN: 0, YELLOW: 1, RED: 2}
UNKNOWN = None
OSS_THRESHOLD_EUR = 10000
OSS_WARN_RATIO = 0.8
WEBHOOK_WINDOW_H = 24
BACKUP_WARN_H = 26
BACKUP_RED_H = 50
RECON_MAX_AGE_H = 26
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
WEBHOOK_FAIL_FRAGMENTS = (
    "[stripe-webhook] webhook.rejected",
    "[stripe-webhook] webhook.lookup_failed",
    "[stripe-webhook] webhook.dedupe_unavailable",
    "[stripe-webhook] payment.orphaned",
)
# name, path, query, response key holding the list (count is preferred)
API_SOURCES = {
    "open_exceptions": ("/admin/ac/exceptions", {"status": "open", "limit": "1"}, "exceptions"),
    "stock_holds": ("/admin/ac/suppliers/stock-holds", {"status": "open", "limit": "200"}, "holds"),
    "pending_approvals": ("/admin/ac/approvals", {"status": "pending", "limit": "1"}, "approvals"),
    "support_inbox": ("/admin/ac/support/queue", {"limit": "1"}, "queue"),
}


def check_local(api: str) -> str:
    host = urllib.parse.urlparse(api).hostname or ""
    if host not in LOCAL_HOSTS:
        raise ValueError(f"digest only talks to the local backend, got host {host!r}")
    return api.rstrip("/")


def count_of(body: dict, key: str, limit: int | None = None):
    """Total count. A list is only trusted when it is shorter than the query limit
    (a full page may be truncated, so the true total is unknown)."""
    c = body.get("count")
    if isinstance(c, int) and not isinstance(c, bool):
        return c
    if isinstance(body.get(key), list):
        n = len(body[key])
        if limit is not None and n >= limit:
            return UNKNOWN
        return n
    return UNKNOWN


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


_default_open = urllib.request.build_opener(_NoRedirect).open


def fetch_counts(api: str, token: str | None, store_id: str | None, opener=None):
    opener = opener or _default_open
    out: dict[str, int | None] = {}
    for name, (path, query, key) in API_SOURCES.items():
        q = dict(query)
        if store_id and name != "stock_holds":
            q["store_id"] = store_id
        req = urllib.request.Request(
            f"{api}{path}?{urllib.parse.urlencode(q)}",
            headers={"Authorization": f"Bearer {token}"} if token else {},
            method="GET",
        )
        try:
            with opener(req, timeout=10) as r:
                out[name] = count_of(json.load(r), key, int(query["limit"]))
        except (urllib.error.URLError, OSError, ValueError):
            out[name] = UNKNOWN
    return out


def backup_age_hours(backup_dir: str | None, now: float):
    if not backup_dir:
        return UNKNOWN
    p = Path(backup_dir)
    try:
        times = [f.stat().st_mtime for f in p.iterdir() if f.is_file()]
    except OSError:
        return UNKNOWN
    return max(0.0, (now - max(times)) / 3600) if times else UNKNOWN  # newest top-level file only


def _line_epoch(ln: str):
    """Epoch of a leading ISO-8601 timestamp, or None when the line has none."""
    m = re.match(r"\s*\[?(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(Z|[+-]\d{2}:?\d{2})?", ln)
    if not m:
        return None
    try:
        t = datetime.fromisoformat(f"{m.group(1)}T{m.group(2)}")
    except ValueError:
        return None
    tz = m.group(3)
    if tz and tz != "Z":
        sign = 1 if tz[0] == "+" else -1
        d = tz[1:].replace(":", "")
        off = sign * (int(d[:2]) * 3600 + int(d[2:]) * 60)
        return t.replace(tzinfo=timezone.utc).timestamp() - off
    return t.replace(tzinfo=timezone.utc).timestamp()


def webhook_failures(log_file: str | None, now: float | None = None, window_h: float = WEBHOOK_WINDOW_H):
    """Failure lines from the last window_h hours. A matching line without a
    readable timestamp is counted (fail closed)."""
    if not log_file:
        return UNKNOWN
    now = time.time() if now is None else now
    n = 0
    try:
        with open(log_file, encoding="utf-8", errors="replace") as f:
            for ln in f:
                if not any(x in ln for x in WEBHOOK_FAIL_FRAGMENTS):
                    continue
                ts = _line_epoch(ln)
                if ts is None or now - ts <= window_h * 3600:
                    n += 1
    except OSError:
        return UNKNOWN
    return n


def recon_state(recon_file: str | None, now: float):
    """-> (discrepancies, age_hours) from a saved recon-v1 result, or (None, None)."""
    if not recon_file:
        return UNKNOWN, UNKNOWN
    try:
        p = Path(recon_file)
        data = json.loads(p.read_text(encoding="utf-8"))
        n = data.get("discrepancy_count")
        if n is None:
            n = len(data.get("discrepancies", []))
        return int(n), (now - p.stat().st_mtime) / 3600
    except (OSError, ValueError, TypeError, AttributeError):
        return UNKNOWN, UNKNOWN


def judge(m: dict) -> list[tuple[str, str, str, str]]:
    """Pure: metrics -> rows (item, value, level, note)."""
    rows: list[tuple[str, str, str, str]] = []

    def add(item, value, level, note=""):
        rows.append((item, "unknown" if value is UNKNOWN else str(value), level, note))

    def count_row(item, key, red_at=None, note=""):
        v = m.get(key)
        if v is UNKNOWN:
            add(item, v, YELLOW, "could not read")
        elif red_at is not None and v >= red_at:
            add(item, v, RED, note)
        elif v > 0:
            add(item, v, YELLOW, note)
        else:
            add(item, v, GREEN)

    count_row("Open exceptions", "open_exceptions", red_at=10, note="work the exception queue")
    count_row("Open stock holds", "stock_holds", note="supplier feed holds")
    count_row("Pending approvals", "pending_approvals", note="waiting for an operator")
    count_row("Failed webhook events (log)", "webhook_failures", red_at=1, note="see launch-week-alerts.md")
    count_row("Support inbox", "support_inbox", note="queue length")

    d, age = m.get("recon_discrepancies"), m.get("recon_age_h")
    if d is UNKNOWN:
        add("Ledger reconciliation", d, YELLOW, "no recon result supplied")
    elif d > 0:
        add("Ledger reconciliation", f"{d} discrepancies", RED, "money does not reconcile")
    elif age is not UNKNOWN and age > RECON_MAX_AGE_H:
        add("Ledger reconciliation", f"clean, {age:.0f} h old", YELLOW, "run recon-v1 again")
    else:
        add("Ledger reconciliation", "clean", GREEN)

    b = m.get("backup_age_h")
    if b is UNKNOWN:
        add("Newest backup", b, YELLOW, "no backup found")
    elif b > BACKUP_RED_H:
        add("Newest backup", f"{b:.0f} h old", RED, "backup is stale")
    elif b > BACKUP_WARN_H:
        add("Newest backup", f"{b:.0f} h old", YELLOW, "daily backup missed")
    else:
        add("Newest backup", f"{b:.0f} h old", GREEN)

    s = m.get("oss_sales_eur")
    if s is UNKNOWN:
        add("OSS cross-border sales", s, YELLOW, "pass --oss-sales-eur")
    elif s >= OSS_THRESHOLD_EUR:
        add("OSS cross-border sales", f"EUR {s:.0f}", RED, f"over EUR {OSS_THRESHOLD_EUR} threshold")
    elif s >= OSS_THRESHOLD_EUR * OSS_WARN_RATIO:
        add("OSS cross-border sales", f"EUR {s:.0f}", YELLOW, "80% of the EUR 10000 threshold")
    else:
        add("OSS cross-border sales", f"EUR {s:.0f}", GREEN)
    return rows


def verdict(rows) -> str:
    return max((r[2] for r in rows), key=RANK.__getitem__, default=GREEN)


def render(rows, level: str, generated: str) -> str:
    lines = [f"# Daily ops digest {generated}", "", f"**{level}**", "",
             "| Item | Value | Status | Note |", "|---|---|---|---|"]
    lines += [f"| {i} | {v} | {lv} | {n} |" for i, v, lv, n in rows]
    lines += ["", "UNKNOWN means the source could not be read; it counts as YELLOW.", ""]
    return "\n".join(lines)


def main(argv=None, opener=None, now: float | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", required=True)
    ap.add_argument("--api", default="http://127.0.0.1:9000")
    ap.add_argument("--token-env", default="AC_ADMIN_TOKEN")
    ap.add_argument("--store-id")
    ap.add_argument("--log-file")
    ap.add_argument("--recon-file")
    ap.add_argument("--backup-dir")
    ap.add_argument("--oss-sales-eur", type=float)
    a = ap.parse_args(argv)
    if a.oss_sales_eur is not None and not a.oss_sales_eur >= 0:
        ap.error("--oss-sales-eur must be >= 0")
    now = time.time() if now is None else now
    api = check_local(a.api)
    m = fetch_counts(api, os.environ.get(a.token_env), a.store_id, opener)
    m["webhook_failures"] = webhook_failures(a.log_file, now)
    m["recon_discrepancies"], m["recon_age_h"] = recon_state(a.recon_file, now)
    m["backup_age_h"] = backup_age_hours(a.backup_dir, now)
    m["oss_sales_eur"] = a.oss_sales_eur if a.oss_sales_eur is not None else UNKNOWN
    rows = judge(m)
    level = verdict(rows)
    out = Path(a.out)
    out.write_text(render(rows, level, time.strftime("%Y-%m-%d", time.gmtime(now))), encoding="utf-8")
    Path(str(out) + ".status").write_text(level + "\n", encoding="utf-8")
    print(level)
    return RANK[level]


if __name__ == "__main__":
    sys.exit(main())
