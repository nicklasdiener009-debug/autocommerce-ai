# Owner one-pager

Status: skeleton (FINAL-10); numbers and verdict are filled when FINAL-09 and the final reconciliation are DONE
Owner: lead

One page, plain language. Detail: [go-no-go.md](go-no-go.md).

## Where we are
- Verdict: _empty_ (test mode) / _empty_ (live). Applies to commit _empty_.
- What works in test mode: _empty_ (from the rehearsal).
- Test coverage and rows verified: _empty_ of _empty_ (from the checklist; rows that cannot be proven in test mode stay marked with the reason).

## What only you can do (five steps)
1. **Supplier credentials**: create the account, paste the credentials into the secret store (never into chat).
2. **VAT OSS**: register for OSS, or confirm the seller-country route below EUR 10,000.
3. **Hosting**: pick the host, give Claude deploy access to staging.
4. **Stripe live "yes"**: say yes only after the test cycle and 7 clean reconciliation days.
5. **Seller identity**: fill the `LEGAL_SELLER_*` values.

## What stays off until you say so
Live payments, ads, customer messages, search indexing, support auto-handling, promotions.

## Biggest open risks
_empty_ (max 3, from go-no-go section 4).

## Next after you act
Claude re-runs preflight and the rehearsal on the real host, then asks for the live "yes".
