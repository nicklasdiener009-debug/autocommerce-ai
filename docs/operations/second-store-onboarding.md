# Second store onboarding (B168-07)

Status: proposed. Evidence: agent-run in a cloud container on main c65edb8b, test DB only.

Launch model (owner decision): **one seller and one mail sender for all stores**. `LEGAL_SELLER_*`, `MAIL_FROM` and the invoice seller are process-wide env values (`src/lib/invoicing/seller.ts`, notifications email options), not per store. A second store therefore reuses them; per-store seller data is out of scope.

## Steps
1. Preview then provision from a spec: `POST /admin/ac/store-registry/preview`, then `POST /admin/ac/store-registry` with `{spec}` (name, brand, niche, markets, languages, currencies, storefront_url, policy_refs terms/privacy/returns/imprint). Creates the store profile and its own sales channel in `draft`; repeating is idempotent; a shared or default sales channel is refused.
2. Publishable key per store: the seed creates one key per channel (`store2_publishable_key` in the `seed:demo` log). A second storefront process uses that key (`NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY`, baked at build time).
3. Shipping and markets (B169-12): provisioning now creates the shipping profile, a fulfilment set with one service zone per enabled market and the "Standard shipping" option (D-045 rates, carrier-neutral) on the stock location of the store's channel. NL and DE only: other markets have no rate proposal (shipping-rates-proposal.md is all GUESS) and are skipped with a log line. Medusa allows one fulfilment set per stock location, so a store on its own location gets its own set (zones named `... <location id>`); stores that share a location share its options. Repeating the spec creates nothing. Test: `integration-tests/http/store-shipping-provision.spec.ts` (store 2 lists the option and starts a Stripe TEST checkout against the local fixture; store 1 unchanged).
4. Status: `POST /admin/ac/store-registry/:id/status` `{to}`. `active` needs the governance action `store.activate` (denied while live is not enabled by owner decision), `paused` and `archived` are plain transitions and close the sales channel.
5. Run `scripts/ops/store2_rehearsal.sh` after any change to the registry, seed or store scoping.

## Rehearsal result
`scripts/ops/store2_rehearsal.sh`: store-registry 13/13, store-isolation 7 passed + 1 todo (campaigns), seed-two-stores 2/2, store-two-store-regression 1/1, store-channel-guard 12/12, store-launch 15/15. Pause and archive: covered by store-registry (pause denies, recovers, repeats idempotently; close failure fails closed; archived store stays archived).
