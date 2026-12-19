#!/usr/bin/env python3
"""Print (and optionally check) the e-mail DNS records for the one sender domain (B164-02).

One sender and one mail provider serve all stores. The backend sends through
SMTP (MAIL_TRANSPORT=smtp, MAIL_FROM); the relay provider is an open owner
decision (P3-05), so provider-specific values (SPF include, DKIM selector and
target, return-path target) are arguments taken from the provider's setup page.
Nothing is guessed: a missing provider value is printed as <FROM-PROVIDER>.

Usage:
  python3 -I scripts/ops/dns_records.py --domain shop.example --spf-include spf.provider.example \\
      --dkim-selector s1 --dkim-target s1.domainkey.provider.example \\
      --return-path-host bounce --return-path-target bounce.provider.example \\
      --dmarc-rua dmarc@shop.example [--dmarc-policy none|quarantine|reject]
  python3 -I scripts/ops/dns_records.py --env-file apps/backend/.env ...   # domain from MAIL_FROM
  ... --check [--resolver 1.1.1.1]      # run dig, report PRESENT / MISSING / MISMATCH, exit 1 on any non-PRESENT

Defaults follow the rollout plan: DMARC starts at p=none (monitor), then
quarantine after a clean week, then reject. SPF ends in ~all until the
provider's record is verified, then -all. Never put the DKIM private key
anywhere; only the public selector record is published.

Python 3.11+ standard library only; --check needs `dig` (dnsutils).
"""

from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

PLACEHOLDER = "<FROM-PROVIDER>"
DOMAIN_RE = re.compile(r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
SAFE_ARG_RE = re.compile(r"^[A-Za-z0-9._@:+=/-]+$")


@dataclass(frozen=True)
class Record:
    name: str
    rtype: str
    value: str
    purpose: str


def domain_from_mail_from(value: str) -> str | None:
    m = re.search(r"@([A-Za-z0-9.-]+)>?\s*$", value.strip().strip('"'))
    return m.group(1).lower() if m else None


def read_env_domain(path: str) -> str | None:
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line.startswith("MAIL_FROM="):
            return domain_from_mail_from(line.split("=", 1)[1])
    return None


def build_records(domain: str, spf_include: str | None, dkim_selector: str | None,
                  dkim_target: str | None, rp_host: str | None, rp_target: str | None,
                  dmarc_rua: str | None, dmarc_policy: str = "none",
                  spf_all: str = "~all") -> list[Record]:
    if dmarc_policy not in ("none", "quarantine", "reject"):
        raise ValueError("dmarc policy must be none, quarantine or reject")
    if spf_all not in ("~all", "-all"):
        raise ValueError("spf qualifier must be ~all or -all")
    spf = f"v=spf1 include:{spf_include or PLACEHOLDER} {spf_all}"
    rua = f"; rua=mailto:{dmarc_rua}" if dmarc_rua else ""
    sel = dkim_selector or PLACEHOLDER
    out = [
        Record(domain, "TXT", spf, "SPF: which servers may send for the domain (one SPF record only)"),
        Record(f"{sel}._domainkey.{domain}", "CNAME", dkim_target or PLACEHOLDER,
               "DKIM: public signing key published by the provider (CNAME or TXT as the provider says)"),
        Record(f"_dmarc.{domain}", "TXT", f"v=DMARC1; p={dmarc_policy}{rua}; adkim=s; aspf=s; pct=100",
               "DMARC: policy and report address"),
    ]
    out.append(Record(f"{rp_host or PLACEHOLDER}.{domain}", "CNAME",
                      rp_target or PLACEHOLDER,
                      "Return-path (bounce domain) so SPF aligns with the From domain"))
    return out


def normalise(v: str) -> str:
    return re.sub(r"\s+", " ", v.strip().strip('"').rstrip(".")).lower()


def dig(name: str, rtype: str, resolver: str | None) -> list[str]:
    cmd = ["dig", "+short", "+time=3", "+tries=2"]
    if resolver:
        cmd.append(f"@{resolver}")
    cmd += [name, rtype]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
    lines = [ln for ln in res.stdout.splitlines() if ln.strip()]
    if rtype == "TXT":  # join the quoted chunks of one string
        lines = [re.sub(r'"\s+"', "", ln) for ln in lines]
    return lines


def judge(rec: Record, answers: list[str]) -> str:
    if PLACEHOLDER in rec.value or PLACEHOLDER in rec.name:
        return "SKIP (provider value not given)"
    want = normalise(rec.value)
    got = [normalise(a) for a in answers]
    if not got:
        return "MISSING"
    if rec.rtype == "TXT" and rec.name.startswith("_dmarc."):
        return "PRESENT" if any(g.startswith("v=dmarc1") for g in got) else "MISMATCH"
    if rec.rtype == "TXT":  # SPF: exactly one v=spf1 record, containing the wanted include
        spf = [g for g in got if g.startswith("v=spf1")]
        if len(spf) > 1:
            return "MISMATCH (more than one SPF record)"
        inc = re.search(r"include:(\S+)", want)
        return "PRESENT" if spf and inc and f"include:{inc.group(1)}" in spf[0] else "MISMATCH"
    return "PRESENT" if want in got else "MISMATCH"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--domain")
    p.add_argument("--env-file")
    p.add_argument("--spf-include")
    p.add_argument("--spf-all", default="~all")
    p.add_argument("--dkim-selector")
    p.add_argument("--dkim-target")
    p.add_argument("--return-path-host")
    p.add_argument("--return-path-target")
    p.add_argument("--dmarc-rua")
    p.add_argument("--dmarc-policy", default="none")
    p.add_argument("--check", action="store_true")
    p.add_argument("--resolver")
    a = p.parse_args(argv)
    domain = (a.domain or (read_env_domain(a.env_file) if a.env_file else None) or "").lower()
    if not DOMAIN_RE.match(domain):
        print("error: give --domain or --env-file with MAIL_FROM on a real domain", file=sys.stderr)
        return 2
    for v in (a.spf_include, a.dkim_selector, a.dkim_target, a.return_path_host,
              a.return_path_target, a.dmarc_rua, a.resolver):
        if v and not SAFE_ARG_RE.match(v):
            print("error: unexpected characters in an argument", file=sys.stderr)
            return 2
    try:
        recs = build_records(domain, a.spf_include, a.dkim_selector, a.dkim_target,
                             a.return_path_host, a.return_path_target, a.dmarc_rua,
                             a.dmarc_policy, a.spf_all)
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    if not a.check:
        for r in recs:
            print(f"{r.rtype:<6} {r.name}\n       {r.value}\n       # {r.purpose}")
        return 0
    if not shutil.which("dig"):
        print("error: dig not found (install dnsutils)", file=sys.stderr)
        return 2
    bad = 0
    for r in recs:
        name = r.name
        try:
            status = "SKIP (provider value not given)" if PLACEHOLDER in name + r.value else \
                judge(r, dig(name, r.rtype, a.resolver))
        except (subprocess.SubprocessError, OSError):
            status = "MISSING (dig failed)"
        if not status.startswith(("PRESENT", "SKIP")):
            bad += 1
        print(f"{status:<10} {r.rtype:<6} {name}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
