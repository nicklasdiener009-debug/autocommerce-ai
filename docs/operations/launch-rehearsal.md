# Launch-day rehearsal on the staging stack (AG-015-39)

Status: proposed
Owner: DevOps (AG-015-39)

A walk through the owner's launch day on the private staging stack, in TEST mode only: no Stripe keys, no real mail, no real money. Everything below was run on 2026-12-12 in a cloud container (Docker 29.9.3, amd64) on main `3a9d362` merged with `task/AG-015-22-two-store-seed` and `task/AG-015-22-preflight`. This is agent-reported evidence from one run; screenshots are in [`launch-rehearsal/`](launch-rehearsal/).

## Verdict
The stack boots and a customer can buy and get a confirmation mail. The owner **cannot yet run a launch day end to end**: no product reaches a store through the staging stack, the first storefront serves a store the admin tools cannot see, orders cannot be fulfilled through order operations, support cases cannot be closed, and the preflight cannot judge the staging env file. Details and the fix list are below.

## How it was run
1. `DOCKER_EXTRA_CA=/root/.ccr/ca-bundle.crt scripts/ops/staging_smoke.sh --keep` (first run failed, see F-01; after the fix 25 checks passed, `STAGING SMOKE OK`).
2. Admin users created with `medusa user -e ... -p ...` (throwaway passwords, rehearsal DB only). A second admin was needed for approvals (F-11).
3. **Stripe stand-in.** The stack has no Stripe key and the sandbox cannot reach Stripe, so checkout cannot complete as shipped (F-04). To rehearse the rest, the integration tests' Stripe fixture server (`apps/backend/integration-tests/fixtures/stripe-fixture-server.ts`) ran in a side container sharing the backend's network namespace, with fixture-only values appended to the local `staging.env` at runtime (`NODE_ENV=test`, a `sk_test_` key and `whsec_` secret built by concatenation, `STRIPE_FIXTURE_API_URL=http://127.0.0.1:12111`), a tiny forwarder so the worker reaches it too, `/v1/refunds` added, and a control call that marks a session paid and posts a locally signed `checkout.session.completed` webhook. The browser opened the Stripe URL of the session, which was answered by a stand-in page (screenshot 05). Nothing committed; no real Stripe call was made.
4. **Second storefront.** Staging runs one storefront bound to the default demo store. A second image was built with the DE store's publishable key and run on `127.0.0.1:8001` (F-03).
5. A real Chrome (headless, Playwright) drove the storefront and the admin at `/app`.

## What worked
| Step | Result |
|---|---|
| Staging smoke | 25 checks pass after F-01 (about 4 min with warm layers). |
| Preflight (`scripts/ops/preflight.py` on the generated `staging.env`) | Runs, never prints values, ends `12 BLOCK ... NOT READY`. Correct in spirit (staging is not production), see F-06. |
| Storefront browse, cart, checkout form in NL and DE | Works, prices correct (NL 12,95; DE store 14,25 = base + 10 %), screenshots 01 to 03, 06. |
| Pay and confirmation | After the signed webhook, order #1 (NL) and #2 (DE) exist, payment `captured`, the order page shows "Vielen Dank" with order number, masked e-mail and totals (06). |
| Order mail | Confirmation lands in Mailpit with the `[STAGING]` banner (07). First mail arrived about 35 s after payment (5 s webhook delay plus one retry). |
| Order operations | Order moves received, payment verified, eligible, `ready_for_routing`. |
| Manual fulfil and ship | Medusa admin API fulfilment and shipment with a tracking number: `fulfillment_status = shipped`. |
| Refund | 5,00 EUR refund request, governance, approval by a second admin, execute: `provider_succeeded`. Finance ledger entries exist for captures. |
| Support case | Contact form intake (202), case appears, classify, draft, approve draft, internal note. Nothing is sent (by design). |
| Pause switch | Global pause set: a new refund execute is denied `paused` and an exception is raised. Lifted afterwards. |
| Alerts | Exceptions queue shows `no_eligible_supplier` for both orders and `governance_denied` for the refund attempts (09). Monitoring lists findings. |
| Store registry | Provisioning the DE store from a spec works and is idempotent. `store.activate` is denied `live_not_enabled` (correct in TEST mode). |
| Publication switch | `POST /admin/ac/stores/:id/switch` turns publication on and off for the DE store (restart stays required). |

## Findings
Severity: **B** blocks a real launch, **M** needs work before launch, **S** small. "Fixed" means fixed on this branch.

| ID | Sev | Finding | Status |
|---|---|---|---|
| F-01 | B | `staging.env.example` and `staging_smoke.sh` lacked `PII_HASH_SECRET`, which `medusa-config.ts` now requires in production, so `db:migrate` died and the smoke test failed on a clean checkout. | **Fixed** (example, smoke script, runbook variable list) |
| F-02 | B | The preflight BLOCKs `NODE_ENV` and `MEDUSA_WORKER_MODE` as "missing" on the staging env file, but those are set by the image and compose, not the env file. It also BLOCKs `https://` for the localhost staging origins. Staging can never pass; the owner cannot tell real problems from expected ones. | **Fixed** (AG-015-42): `preflight.py --staging`; secrets, Stripe and mail checks stay strict |
| F-03 | B | The storefront at :8000 serves the default demo store ("AutoCommerce Demo"). Registry provisioning refuses it (`channel_shared`), so order operations, order list per store, finance and support views never see orders placed there. Only the second store (DE) is a real store, and staging has no storefront for it. | **Fixed** (AG-015-42): second shop container `storefront-de` on :8001 (same image, key read at run time); the default demo store on :8000 stays outside the registry by design, so rehearse on :8001 |
| F-04 | B | Checkout is Stripe only (`pp_stripe-checkout` is the only provider on the region). With no Stripe test key it ends in "De winkel is op dit moment niet bereikbaar" (500 `start.failed`, screenshot 04) and the log says only `reason=Error`. There is no system payment provider, so a no-key rehearsal is impossible without the fixture. The owner needs a Stripe test account for any launch rehearsal. | **Fixed** (AG-015-42): checkout start answers 503 `payment_unavailable` (log reason `payment_not_configured`), nl/de customer message. A Stripe test key is still needed for a real payment |
| F-05 | B | No product can reach a store on staging. Demo products have no supplier link (`link_missing`, 5 monitoring findings). The route chain supplier, research, validation, launch package, approvals, publish needs a configured supplier with a field mapping and feed content; no documented recipe or seed exists. Approve and publish with a store price **could not be rehearsed**. | **Fixed** (AG-015-42): `scripts/ops/rehearse_publish.py` (synthetic supplier, two admins), `store-restarted.js`, `set-demo-image.js`; proven below |
| F-06 | M | Order operations stops at `ready_for_routing` with `routing_blocked:no_offer` (no supplier offer for demo products). A manual Medusa fulfilment works but does not update order operations, which stays `ready_for_routing` after the order is shipped. | **Open, deferred**: needs a lead decision on the order-ops state machine (a manual-fulfilment edge from `ready_for_routing`); a first attempt was reverted, not merged |
| F-07 | M | A support case can never be resolved or closed: statuses `resolved` and `closed` exist but no route writes them. A "damaged mug" message with transliterated German (`beschaedigt`) classified as `other` / `outside_auto_scope` and escalated. There is no storefront contact page, only the API. | **Not needed**: `POST /admin/ac/support/cases/:id/resolve` and `/close` already exist on the base (user only, store scoped, tested) |
| F-08 | M | On this base, a global pause only denies governed actions (refund execute, CEO runs). Checkout start, order mails and `/ready` ignore it (`pause_state: ok` while paused). AG-015-09 (pause enforcement for prices, publish and mails) is on wave 2c and not on this base; re-check after it merges. Checkout start is not covered by AG-015-09 either. | Open: re-run after wave 2c |
| F-09 | M | Refund execution needs, in this order: a `refund.execute` autonomy setting of level 3 or more (with a `decision_ref` shaped `D-nnn`, rehearsal used a throwaway `D-999` in the scratch DB), a governance approval decided by a **different** admin (`self_approval_forbidden`), then execute with the `approval_id`. The owner needs two admin accounts, and a documented recipe. | Open: document in the runbook |
| F-10 | M | Identifier confusion: `order-ops`, `support`, `post-purchase` and `finance` take the **sales channel id** (`sc_...`) as `store_id`, the store registry and `/admin/ac/stores` take `acstore_...`, and registry rows have `acsreg_...`. `order-ops?store_id=acstore_...` answers `store_not_found`. Support routes need the `x-ac-store-id` header instead. | Open |
| F-11 | S | `GET /admin/ac/governance/pauses` returns lifted pauses as `current` (with `active: false`). | Open |
| F-12 | S | Admin browser console: a React hydration warning on the order page (a block inside a paragraph, Medusa order page extension) and a 401 and a 404 on first load; the admin loads fonts from `cdn.jsdelivr.net`, which is unreachable here (the page still works). | Open, not investigated |
| F-13 | S | The seed's first store has no `store_profile`, so `GET /admin/ac/stores` lists only the DE store. | Open (follows from F-03) |
| F-15 | S | After merging the preflight and two-store-seed branches, `test_preflight` failed because `MARKETING_SWEEP_MAX` and `SEED_SECOND_STORE` were unlisted. | **Fixed** (added to IGNORED) |
| F-14 | S | Not rehearsed: real Stripe checkout and webhooks, a real VM, backups on staging, Arm, ad campaigns, supplier orders, returns, customer-facing mail other than the order confirmation. |  |

## Re-run of the publish path (AG-015-42)
Docker staging stack from the merged branch (wave 2c head `49a4d934` plus this branch), smoke `27 passed, 0 failed` (includes the second shop on :8001). Two admin users, DE registry store, synthetic supplier `demo-feed`, driven by `scripts/ops/rehearse_publish.py` (agent-reported, one run): import (3 syncs), lifecycle and research CLIs, costs, four attestations, store price, validation run (eligible), launch package, launch and publication approvals **decided by the second admin**, accept, publish: event `applied`. A shopper of the DE store sees the product at 39,95 € inkl. MwSt. in a real Chrome ([15](launch-rehearsal/15-shop-de-published-product.png), [14](launch-rehearsal/14-shop-de-home.png)). Governance and four-eyes were not bypassed.

What the wave 2c base added that a launch must meet (the script handles all):
- every launch call needs `store_id` in the body;
- the content gate wants descriptions of 60 characters or more that differ per locale, an image with alt text, and weight plus dimensions per variant;
- the supplier import accepts only https images from `CATALOGUE_IMAGE_HOSTS`, and validation fetches them (`images.valid`).

**Environment-blocked here.** The safe HTTP client connects directly, and this sandbox only reaches the internet through a proxy, so a real image could not be validated (`unreachable`). The run used the bundled demo image, which validation accepts without a fetch, set with `set-demo-image.js` (the import refuses it). With a real https image host and direct egress the feed path is expected to work; **not tested**. Also not done: a browser login to the admin UI (the sign-in did not complete over plain http in headless Chrome; not investigated), so the approvals were shown through the API only, and the full-suite backend unit and HTTP integration runs (only the touched specs ran).

New finding **F-16 (M)**: no admin route sets image alt text, so a product without a feed image cannot pass the content gate by hand.

## Launch-day order of work, as the stack allows today
1. Boot (`staging_smoke.sh --keep`), create two admin users with invites.
2. Provision stores from a spec (`POST /admin/ac/store-registry`); `store.activate` stays denied until live is enabled by an owner decision.
3. Product publication: `scripts/ops/rehearse_publish.py` (see the re-run section).
4. Storefront order: needs a Stripe **test** key and the `stripe-cli` forwarder (F-04).
5. Order operations, fulfilment, refund (two admins, F-09), support (F-07), pause (F-08) and exceptions as above.

## Repeating the rehearsal
Re-run steps 1 to 5 of "How it was run". The fixture server and Playwright scripts used here were scratch tooling and are not committed; if the owner wants this repeatable, a follow-up should add a `--fixture-stripe` mode to `staging_smoke.sh` (F-04) and a browser walk to the CI e2e job.

## Order rehearsal without Stripe (B111-04)
`scripts/ops/rehearse_order.py` plus the exec script `apps/backend/src/scripts/staging-order-fixture.js` create a paid order through Medusa's system payment provider (re-labelled as the Stripe provider id so the supplier-order payment check accepts it) and walk supplier order, submit (simulation), admin shipment, mail catcher. Staging only: the fixture needs `AC_ENVIRONMENT=staging` (now in `staging.env.example`; unset in a production-mode container resolves to `misconfigured` and denies governed actions) and `AC_STAGING_FIXTURES=1`, and refuses any live Stripe key. Refund stays BLOCKED without a Stripe TEST key. Known results: the shipped-notice mail is parked (`live_not_enabled`, governance), and the finance ledger producer skips (`stripe_not_configured`).

