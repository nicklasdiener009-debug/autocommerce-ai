#!/usr/bin/env python3
"""Domain, TLS and header check for any URL (B164-03). Read-only: GET requests only.

  python3 -I scripts/ops/domain_check.py https://shop.example [--www-host www.shop.example]
        [--ca-file FILE] [--connect ADDR] [--http-port N] [--warn-days 21] [--fail-days 7] [--json]

Checks (OK / WARN / FAIL per line, exit 1 on any FAIL, 2 on bad input):
  dns       the host resolves (A/AAAA); CNAME shown when `dig` exists
  tls       certificate verifies for the host, days left (WARN under --warn-days, FAIL under --fail-days)
  http      http://host/ redirects (301/308) to https on the same host
  www       https://www.host/ redirects (301/308) to the apex host (WARN when www does not resolve)
  hsts      Strict-Transport-Security max-age >= 15552000, WITHOUT includeSubDomains and without preload (owner decision)
  headers   nosniff, Referrer-Policy, Permissions-Policy, clickjacking guard (frame-ancestors or X-Frame-Options),
            CSP or CSP-Report-Only, no version in Server

--connect ADDR sends every request to ADDR (Host header and SNI keep the real names): for tests and for
checking a server before DNS points at it. Python 3.11+ standard library only.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import socket
import ssl
import subprocess
import sys
from datetime import datetime, timezone
from urllib.parse import urlsplit

HSTS_MIN = 15552000
SAFE_HOST = re.compile(r"^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$")


def fetch(scheme: str, host: str, port: int, connect: str | None, path: str = "/",
          ctx: ssl.SSLContext | None = None, timeout: float = 8.0) -> tuple[int, dict[str, str], dict | None]:
    """One GET without following redirects. Returns (status, lowercased headers, peer cert or None)."""
    raw = socket.create_connection((connect or host, port), timeout=timeout)
    cert = None
    try:
        sock = raw
        if scheme == "https":
            sock = (ctx or ssl.create_default_context()).wrap_socket(raw, server_hostname=host)
            cert = sock.getpeercert()
        else:
            sock = raw
        sock.sendall(f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: ac-domain-check\r\n"
                     "Accept: */*\r\nConnection: close\r\n\r\n".encode())
        buf = b""
        while b"\r\n\r\n" not in buf and len(buf) < 65536:
            chunk = sock.recv(4096)
            if not chunk:
                break
            buf += chunk
    finally:
        try:
            sock.close()
        except UnboundLocalError:
            pass
        raw.close()
    head = buf.split(b"\r\n\r\n", 1)[0].decode("latin-1").split("\r\n")
    m = re.match(r"HTTP/\d(?:\.\d)? (\d{3})", head[0])
    if not m:
        raise OSError("not an HTTP response")
    headers: dict[str, str] = {}
    for line in head[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = (headers[k.strip().lower()] + ", " + v.strip()) if k.strip().lower() in headers else v.strip()
    return int(m.group(1)), headers, cert


def cert_days_left(cert: dict, now: datetime | None = None) -> float:
    not_after = datetime.fromtimestamp(ssl.cert_time_to_seconds(cert["notAfter"]), timezone.utc)
    return (not_after - (now or datetime.now(timezone.utc))).total_seconds() / 86400


def judge_hsts(value: str | None) -> tuple[str, str]:
    if not value:
        return "FAIL", "no Strict-Transport-Security header"
    low = value.lower()
    m = re.search(r"max-age=(\d+)", low)
    if not m:
        return "FAIL", "no max-age"
    if "includesubdomains" in low:
        return "FAIL", "includeSubDomains is set (decision: HSTS without includeSubDomains)"
    if re.search(r"(^|;)\s*preload", low):
        return "FAIL", "preload is set (needs includeSubDomains and an owner decision)"
    if int(m.group(1)) < HSTS_MIN:
        return "WARN", f"max-age {m.group(1)} is under {HSTS_MIN} (6 months)"
    return "OK", f"max-age={m.group(1)}, no includeSubDomains"


def judge_headers(h: dict[str, str]) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    if h.get("x-content-type-options", "").lower() != "nosniff":
        out.append(("FAIL", "X-Content-Type-Options: nosniff missing"))
    if not h.get("referrer-policy"):
        out.append(("FAIL", "Referrer-Policy missing"))
    if not h.get("permissions-policy"):
        out.append(("WARN", "Permissions-Policy missing"))
    csp = h.get("content-security-policy", "")
    if not (csp or h.get("content-security-policy-report-only")):
        out.append(("WARN", "no Content-Security-Policy (or Report-Only)"))
    if "frame-ancestors" not in csp.lower() and "frame-ancestors" not in h.get("content-security-policy-report-only", "").lower() \
            and not h.get("x-frame-options"):
        out.append(("FAIL", "no clickjacking guard (frame-ancestors or X-Frame-Options)"))
    if re.search(r"\d", h.get("server", "")):
        out.append(("WARN", f"Server header shows a version: {h['server']}"))
    return out or [("OK", "all expected headers present")]


def location_host(h: dict[str, str]) -> tuple[str | None, str | None]:
    loc = h.get("location", "")
    u = urlsplit(loc)
    return u.scheme or None, (u.hostname or None)


def run(url: str, www_host: str | None, ca_file: str | None, connect: str | None,
        http_port: int, warn_days: float, fail_days: float) -> list[tuple[str, str, str]]:
    u = urlsplit(url)
    if u.scheme != "https" or not u.hostname or not SAFE_HOST.match(u.hostname):
        raise ValueError("give an https:// URL with a plain host name")
    host, port = u.hostname, u.port or 443
    www = www_host or ("www." + host if not host.startswith("www.") else None)
    ctx = ssl.create_default_context(cafile=ca_file) if ca_file else ssl.create_default_context()
    res: list[tuple[str, str, str]] = []

    try:
        infos = socket.getaddrinfo(connect or host, port, proto=socket.IPPROTO_TCP)
        extra = ""
        if shutil.which("dig") and not connect:
            cn = subprocess.run(["dig", "+short", "CNAME", host], capture_output=True, text=True, timeout=15, check=False).stdout.strip()
            extra = f", CNAME {cn}" if cn else ""
        res.append(("dns", "OK", f"{len({i[4][0] for i in infos})} address(es){extra}"))
    except OSError as e:
        res.append(("dns", "FAIL", f"does not resolve ({e.__class__.__name__})"))
        return res

    try:
        status, headers, cert = fetch("https", host, port, connect, "/", ctx)
    except (OSError, ssl.SSLError) as e:
        res.append(("tls", "FAIL", f"handshake or request failed: {getattr(e, 'reason', None) or e.__class__.__name__}"))
        return res
    days = cert_days_left(cert or {"notAfter": "Jan  1 00:00:00 1970 GMT"})
    st = "FAIL" if days < fail_days else "WARN" if days < warn_days else "OK"
    res.append(("tls", st, f"certificate valid, {days:.0f} days left"))

    try:
        s, h, _ = fetch("http", host, http_port, connect)
        sch, lh = location_host(h)
        ok = s in (301, 308) and sch == "https" and lh == host
        res.append(("http", "OK" if ok else "FAIL",
                    f"http://{host}/ -> {s} {h.get('location', '')}" if s in (301, 302, 307, 308) else f"http://{host}/ answers {s}, no redirect to https"))
    except OSError as e:
        res.append(("http", "WARN", f"port {http_port} not reachable ({e.__class__.__name__})"))

    if www:
        try:
            s, h, _ = fetch("https", www, port, connect, "/", ctx)
            sch, lh = location_host(h)
            ok = s in (301, 308) and lh == host
            res.append(("www", "OK" if ok else "FAIL",
                        f"{www} -> {s} {h.get('location', '')}" if h.get("location") else f"{www} answers {s} without redirect to {host}"))
        except (OSError, ssl.SSLError) as e:
            res.append(("www", "WARN", f"{www} not reachable or no certificate ({e.__class__.__name__})"))

    st, msg = judge_hsts(headers.get("strict-transport-security"))
    res.append(("hsts", st, msg))
    for st, msg in judge_headers(headers):
        res.append(("headers", st, msg))
    return res


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("url")
    p.add_argument("--www-host")
    p.add_argument("--ca-file")
    p.add_argument("--connect")
    p.add_argument("--http-port", type=int, default=80)
    p.add_argument("--warn-days", type=float, default=21)
    p.add_argument("--fail-days", type=float, default=7)
    p.add_argument("--json", action="store_true")
    a = p.parse_args(argv)
    for v in (a.www_host, a.connect):
        if v and not SAFE_HOST.match(v):
            print("error: bad host argument", file=sys.stderr)
            return 2
    try:
        res = run(a.url, a.www_host, a.ca_file, a.connect, a.http_port, a.warn_days, a.fail_days)
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    if a.json:
        print(json.dumps([{"check": c, "status": s, "detail": d} for c, s, d in res]))
    else:
        for c, s, d in res:
            print(f"{s:<5} {c:<8} {d}")
    return 1 if any(s == "FAIL" for _, s, _ in res) else 0


if __name__ == "__main__":
    sys.exit(main())
