# Go / no-go: test-mode launch decision

Status: skeleton (FINAL-10); verdict fields are filled by FINAL-09, never by hand here
Owner: lead

Evidence per line is a link or a ledger id. Anything not run in test mode is "not tested", not green. The older review-by-review consolidation stays in [operations/go-no-go.md](../operations/go-no-go.md); the owner's open items in [operations/owner-launch-todo.md](../operations/owner-launch-todo.md); the checks in [go-live-checklist.md](../operations/go-live-checklist.md) and [activation-checklist.md](../operations/activation-checklist.md).

## 1. Verdict
| Question | Verdict | Evidence | Filled by |
|---|---|---|---|
| Test-mode (Stripe test keys, local or staging stack, no real customer): GO or NO-GO | _empty_ | _empty_ | FINAL-09 |
| Live mode (real money, real customers): GO or NO-GO | _empty_ | _empty_ | FINAL-09, owner decides |
| Head sha and CI run the verdict applies to | _empty_ | _empty_ | FINAL-09 |
| Date and who ran the rehearsal | _empty_ | _empty_ | FINAL-09 |

Rule: live mode stays NO-GO until every item in section 3 is ticked by the owner. Budget is EUR 0; nothing live is enabled by this document.

## 2. Rehearsal evidence (FINAL-09 fills each row)
| Step | Result | Evidence |
|---|---|---|
| Order to payment to supplier order to shipping | _empty_ | |
| Refund and returns | _empty_ | |
| Supplier cancel | _empty_ | |
| Privacy request (export, erase) | _empty_ | |
| Alert drill (alerts reach the owner) | _empty_ | |
| Preflight / go-live-check exit code | _empty_ | |
| Backup restore drill | _empty_ | |
| Open High or Medium findings at the head | _empty_ | |

## 3. Owner-only items (each is a short step; Claude cannot do these)
Tick when done. Detail for every line lives in [owner-launch-todo.md](../operations/owner-launch-todo.md).

| # | Item | What you do (one step) | Needed before | Done |
|---|---|---|---|---|
| 1 | Supplier credentials | Create the supplier account(s) and paste the API credentials into the hosting secret store under the names in [env-reference.md](../operations/env-reference.md); never into chat or the repo | first real supplier order | [ ] |
| 2 | VAT OSS registration | Register for the EU One-Stop-Shop with your tax office (or confirm seller-country VAT below the EUR 10,000 threshold and say so) | first sale outside the seller country | [ ] |
| 3 | Hosting choice | Pick the host from [staging-deployment-design.md](../operations/staging-deployment-design.md) and give Claude access to deploy staging | staging and live | [ ] |
| 4 | Stripe live "yes" | Say yes in the project chat after the test cycle and 7 clean reconciliation days (new decision superseding D-020); then set `AC_ALLOW_LIVE_PAYMENTS` and `AC_LIVE_PAYMENT_STORES` | first real payment | [ ] |
| 5 | Seller identity | Fill `LEGAL_SELLER_*` (name, address, country, KvK, VAT ID, support contact) in the secret store | legal pages, invoices, live | [ ] |

Not owner items any more (Claude self-reviews against primary sources and lists residual risk, never legal or tax advice): legal pages, VAT invoice wording, retention years. See [launch-self-review-summary.md](../operations/launch-self-review-summary.md).

## 4. Open risks carried into the verdict (FINAL-09 fills)
| Risk | Severity | Owner | Accepted by |
|---|---|---|---|
| _empty_ | | | |

## 5. Not tested in test mode (state the reason)
| Area | Why not testable | What proves it later |
|---|---|---|
| Real card payments and payouts | Stripe live not enabled | first owner order, then refund |
| Real supplier fulfilment | no supplier credentials | item 1 above |
| Production hosting, TLS, DNS | hosting not chosen | item 3 above |
| Real customer mail delivery over https | staging is http | check on the https domain at go-live |

## Change log
- FINAL-10: skeleton created; no verdict.
