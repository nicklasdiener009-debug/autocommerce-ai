# Domain, TLS and hosting setup

Status: proposed
Owner: DevOps (B164-03)

What must be true for a public shop domain, and the one command that checks it. Public hosting itself (VM, TLS mode, access control) is an open owner decision (P3-02/P3-03); until then only the private staging stack exists ([staging runbook](staging-runbook.md), [`Caddyfile.staging`](../../Caddyfile.staging)). Nothing here deploys or costs anything.

## Target state
| Item | Required |
|---|---|
| DNS | apex `A`/`AAAA` (or `ALIAS`) to the server; `www` as `CNAME` to the apex or its own `A` |
| TLS | valid certificate for apex and `www`, automatic renewal, at least 21 days left at all times |
| http to https | `http://apex/` answers 301 or 308 to `https://apex/` |
| www to apex | `https://www.apex/` answers 301 or 308 to `https://apex/` (one canonical host) |
| HSTS | `Strict-Transport-Security: max-age=31536000`, **without** `includeSubDomains` and without `preload` (owner decision: other subdomains may stay on HTTP, mail tools included) |
| Headers | `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, a CSP or CSP-Report-Only, `frame-ancestors` or `X-Frame-Options`, no version in `Server` |
| E-mail | SPF, DKIM, DMARC: see `docs/operations/email-dns.md` (branch task/B164-02-email-dns) |

## Check it
```
python3 -I scripts/ops/domain_check.py https://shop.example
python3 -I scripts/ops/domain_check.py https://shop.example --json        # for the alert probe
python3 -I scripts/ops/domain_check.py https://shop.example --connect 203.0.113.10   # before DNS points there
```
Read-only (GET only). Prints OK/WARN/FAIL per check, exit 1 on any FAIL. Certificate WARN under 21 days, FAIL under 7. Works against any URL; `--ca-file` trusts a private CA, `--http-port` sets the plain-HTTP port for the redirect check. Tests: `python3 -m unittest scripts.tests.test_domain_check` (local stub servers with a throwaway certificate, no network).

## Known gap to fix at activation
`Caddyfile.staging` defines the unused `(hsts)` snippet with `includeSubDomains`; the public TLS mode must use the header above instead (the check FAILs otherwise). The file is lead-owned, so it was not changed here.

## Order of work (owner approval needed for each paid or public step)
1. Pick host and domain registrar (cost = owner decision). 2. Point DNS. 3. Enable TLS and the redirects. 4. Run `domain_check.py` until no FAIL. 5. Add the e-mail records. 6. Put the check in the launch probe with `--json`.
