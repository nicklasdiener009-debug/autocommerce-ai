# Owner launch checklist

Status: DRAFT (B123-04, B147-03; 2026-12-13). Not yet reviewed by the owner.
Owner: Owner (every action below); CEO session (preparation).

One page of what only you can do before the first real order. It consolidates `go-live-runbook.md` (on branch task/B123-04-owner-checklist, `docs/ops/`), `stripe-go-live.md` (on branch task/B123-04-owner-checklist, `docs/ops/`), `env-reference.md` (on branch task/B123-04-owner-checklist, `docs/ops/`) and the VAT report (B119-04). Nothing here is done by an agent, and no agent message counts as your approval. Never paste secret values into chat, tickets or the repo; set them on the VM only. Budget stays EUR 0 until you say otherwise. Not legal or tax advice.

## A. Secrets and settings (you set, on the VM)
| # | Item | Owner action | Where to verify |
|---|---|---|---|
| A1 | `ORDER_LINK_SECRET` | Generate 32+ random characters (template: 64 hex) and put it in `staging.env` and the production env. Rotating it kills all outstanding order links. | `python3 -I scripts/ops/preflight.py <env-file>` exits 0 (no BLOCK for it); [go-live-checklist.md](../operations/go-live-checklist.md) row `ORDER_LINK_SECRET` |
| A2 | `LEGAL_SELLER_*` (NAME, ADDRESS, EMAIL, PHONE, KVK, REGISTER, VAT_ID, REPRESENTATIVE) plus `LEGAL_RETURN_ADDRESS`, `LEGAL_DELIVERY_DAYS`, `MAIL_SUPPORT_CONTACT` | Enter real company data, no placeholders. Set `LEGAL_SELLER_COUNTRY` and `LEGAL_SELLER_VAT_ID` only after item C1. | Storefront imprint and terms pages show your data; sample invoice and mail show the seller block; [storefront `.env.example`](../../apps/storefront/.env.example) |
| A3 | `AC_ALLOW_LIVE_PAYMENTS` and `AC_LIVE_PAYMENT_STORES` | Leave both UNSET. Since B119-10 a code gate (`LIVE_PAYMENT_PATHS_READY = false`) refuses every live key whatever these say. Setting them needs a new owner decision superseding D-020 and D-051, and a separate reviewed code change. | Preflight: any `sk_`/`rk_`/`pk_live_` value is BLOCK; `env-reference.md` (on branch task/B123-04-owner-checklist, `docs/ops/`) |
| A4 | Stripe TEST keys on staging | Put `STRIPE_TEST_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (from the test-mode webhook) in `staging.env`. | Staging smoke test incl. declined card ([staging-runbook.md](../operations/staging-runbook.md) 5 and 6) |
| A5 | Email relay and sender | Pick a relay, set SPF/DKIM/DMARC, set `MAIL_FROM`. | `email-deliverability.md` (on branch task/B123-04-owner-checklist, `docs/ops/`) checklist |
| A6 | `REDIS_URL` (required in production) | Set it in the production env for both the server and the worker. Without it Medusa falls back to its in-memory event bus: a paid webhook acknowledged just before a crash or restart is lost (Stripe does not redeliver an acknowledged event). With Redis the queued job is retried after a crash (about 2 minutes, crash drill B136-08 C2). | Backend boot log names `event-bus-redis`; `reports-0915/B136-08-chaos-drill.md` F4 |
| A7 | `POST_PURCHASE_SCHEDULE=on` (production) | Turn it on at [activation-checklist step 4](activation-checklist.md#4-scheduled-job-switches) and keep it on. A refund caught by a crash after Stripe made it stays `submitted` until the refund reconcile sweep (this switch) or an admin presses reconcile; it is never sent twice (crash drill B136-08 C4). | `refund_reconcile_sweep` lines in the worker log every 5 minutes; B136-08 report F3 |

## B. Stripe account (you, in the Stripe dashboard; only after the written go)
1. Activate the account yourself (identity, bank account) and accept the fees.
2. Do not create live keys or a live webhook yet. The code refuses live keys until a separate code change is merged (`stripe-go-live.md` (on branch task/B123-04-owner-checklist, `docs/ops/`) section 3).
3. When that change is merged and you approve in writing: follow `stripe-go-live.md` (on branch task/B123-04-owner-checklist, `docs/ops/`) section 4 with the owner present, one real order of the lowest price on your own card, then refund it.
Verify: Stripe dashboard shows webhook delivery 200; order, mail and ledger entry exist once.

## C. Lawyer and accountant (open questions)
| # | Question | Who | Source |
|---|---|---|---|
| C1 | EU VAT: register for OSS from the first sale (recommended for the current code, which always charges destination-country VAT) or use seller-country VAT below the EUR 10,000 cross-border threshold (needs threshold tracking, not built). High gap before real sales. | Accountant | `reports-0915/B119-04-eu-vat-oss.md` G1 |
| C2 | Seller country of establishment and VAT ID (invoice rules of that member state apply; the app does not validate them). | Accountant | same report G2 |
| C3 | Confirm standard rates NL 21 % and DE 19 % (still marked TEST CONFIGURATION, D-021) and whether any product needs a reduced rate; if yes, decide shipping VAT on mixed baskets. | Accountant | same report G3, G5 |
| C4 | Invoice wording: OSS note, date of supply, numbering across years, e-invoicing; B2B with VAT ID stays out of scope (guest checkout, D-016). | Accountant | same report G6 |
| C5 | Legal pages for NL and DE: terms, privacy, withdrawal, imprint. | Lawyer | `go-live-runbook.md` (on branch task/B123-04-owner-checklist, `docs/ops/`) section 1 item 3, D-032 |

Record each answer in [decisions.md](../org/registers/decisions.md).

## D. Your remaining decisions
- Per-store publication switch: stays off until you turn it on (D-032).
- Client IP and user agent retention in the Medusa access log ([log-privacy.md](../operations/log-privacy.md)).
- Turn off unused connectors and plugins in the Claude project.

## E. GitHub settings (you, in the repository settings)
Source: [ci-cd.md](../engineering/ci-cd.md) and [security baseline](../security/security-baseline.md#github-security-settings-current-state). Only you can change these; an agent cannot.
| # | Setting | Owner action | Verify |
|---|---|---|---|
| E1 | Actions secret `STRIPE_TEST_SECRET_KEY` | Add your Stripe TEST secret key (`sk_test_...` only) under Settings, Secrets and variables, Actions. Without it the `e2e` job is skipped (a skipped job never counts as passed). Never a live key. | The `stripe-gate` job log says `present: yes` and the key check passes ([ci-cd.md](../engineering/ci-cd.md)) |
| E2 | Dependabot alerts | Enable under Settings, Code security. Version updates for npm and GitHub Actions are configured weekly in `.github/dependabot.yml`. | Alerts tab is active |
| E3 | Merge method | Keep "Create a merge commit" allowed: D-019 permits merges only with a merge commit. | A merged PR shows a merge commit |
| E4 | Reviewer account | Review requests to `nckibtw` were refused on PR 120 because that account is not a collaborator of the repository: add it as a collaborator, or review from the repository owner account. | A review request on a new PR is accepted |
| E5 | Branch protection and rulesets | Not available on Free plus a private repository (D-011). Stay on the process rule, or decide to upgrade or make the repository public. If protection becomes available, require the checks `docs`, `tooling-tests`, `workflow-lint`, up-to-date branches and PR-only merges to `main`; `stack` has a path filter, so require it only after dropping that filter ([ci-cd.md](../engineering/ci-cd.md#required-checks)). | Decision recorded in [decisions.md](../org/registers/decisions.md) |
| E6 | Secret scanning and code scanning | Not available on the current plan (paid). The `secrets` job (gitleaks) replaces secret scanning; decide only if you want to pay. | Decision recorded |
| E7 | Workflow permissions | Leave the default token read-only: every job declares `permissions: contents: read`. Fork pull requests get no secrets (GitHub default). | Settings, Actions, General shows read permissions |

## F. Final gate
Go only when A to E are done, `go-live-runbook.md` (on branch task/B123-04-owner-checklist, `docs/ops/`) section 2 is all true with evidence, and you have written "go" in the project naming the store and date. Without it, stop.
