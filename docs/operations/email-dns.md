# E-mail DNS and deliverability

Status: proposed
Owner: DevOps (B164-02)

One sender domain and one SMTP relay serve all stores (decision: one seller and mail sender at launch). The relay provider is still an owner decision (P3-05, see [order notifications](../architecture/order-notifications.md)); this page and [`scripts/ops/dns_records.py`](../../scripts/ops/dns_records.py) are provider-neutral. Provider values come from the provider's domain setup page and are passed as arguments; the script never guesses them (missing values print as `<FROM-PROVIDER>`).

## Print the records
```
python3 -I scripts/ops/dns_records.py --env-file apps/backend/.env \
  --spf-include <provider spf include> --dkim-selector <selector> --dkim-target <dkim cname target> \
  --return-path-host <bounce label> --return-path-target <provider bounce target> \
  --dmarc-rua <mailbox that receives DMARC reports>
```
`--env-file` takes the domain from `MAIL_FROM`; `--domain` overrides it. Add the printed records at the DNS host.

## Check them (needs `dig`)
Same command plus `--check` (optional `--resolver 1.1.1.1`). Prints PRESENT, MISSING, MISMATCH or SKIP per record; exit 1 when any record is missing or wrong, 2 on bad input. Checks: exactly one SPF record containing the provider include, DKIM and return-path targets equal, a DMARC record exists.

## Records and rollout
| Record | Purpose | Rollout |
|---|---|---|
| SPF `TXT` on the domain | allowed senders | `~all` at first, `-all` once the provider's mail verifies |
| DKIM `CNAME`/`TXT` at `<selector>._domainkey` | signature | publish the provider's public record only; the private key stays with the provider |
| DMARC `TXT` at `_dmarc` | policy and reports | `p=none` for a week of reports, then `quarantine`, then `reject` (`--dmarc-policy`) |
| Return-path `CNAME` | bounce domain aligned with From | provider's bounce host; bounces feed the bounce handler |

Strict alignment (`adkim=s; aspf=s`) is on: the From domain, DKIM domain and return-path domain must match.

## Before any real mail
1. Owner picks the provider and approves its cost (activation checklist, customer messages).
2. Records added, `--check` all PRESENT, then send a test to a mailbox tester and read the headers (SPF, DKIM, DMARC = pass). Not done here: no provider, no network.
3. `MAIL_FROM` is a real address on that domain, `SMTP_SECURE=true` or `SMTP_REQUIRE_TLS=true`.
