# FINAL-08 part: PROMPT-014 stage report, newsletter note, open items

Status: report (evidence-based; checklist statuses change only through reconciliation)
Owner: lead

Evidence sources: FINAL-05 report `docs/org/reports/FINAL/FINAL-05-store-rows.md` (PR 199, branch task/FINAL-05-store-rows f0e1b14b; not on main yet) and the B185-08 report (`reports-0915/B185-08.md` in the project files). Classes: **reproduced** = run in a cloud container in this programme's final phase, **static** = review only.

## 1. Stage report PROMPT-014 (row P014-11)
Replaces the draft `../PROMPT-009-015/stage-report-014.md` once PR 199 is merged; the draft stays until then.

| Row | Evidence | Class | Verdict |
|---|---|---|---|
| P014-04 registry preview, provision, activate | http `store-registry`, `store-launch`; module storage 8; unit 33 | reproduced | VERIFIED |
| P014-05 storefront config per store | http `store-registry` config, `store-response-leaks` 3 | reproduced | VERIFIED |
| P014-06 store isolation | http `store-isolation`, `store-two-store-regression`, `store-channel-guard`, `seed-two-stores`, `store-monitoring` | reproduced | VERIFIED |
| P014-07 localisation gate | http `store-registry`, `store-isolation` | reproduced | VERIFIED for the gate; translation workflow UI not exercised |
| P014-08 supplier rules | http `store-registry`, `store-response-leaks` | reproduced | VERIFIED per-store rules; regional routing at runtime not exercised |
| P014-09 cross-store report | http `store-registry` "store-scoped orders and cross-store report" plus "scopes the report ... empty store as zero" | reproduced | VERIFIED |
| P014-10 load test | read load c=10/50/100, 0 errors (products 319 req/s, regions 242 req/s at c=100) | reproduced, one host | VERIFIED (reads only) |

Figures: HTTP run of 8 store suites, 67 passed, 1 todo, 0 failed (FINAL-05). Nothing was activated live: no real store, Stripe account or customer was touched.

Recommendation for P014-11: **accept as VERIFIED for code and tests; keep "no live activation" as the owner gate**. Not covered, stated plainly: multi-store write load (cart create under load), storefront page timings with a browser, second store key under load, regional supplier routing at runtime, translation-status UI.

## 2. B185-08b: newsletter confirmation mail is skipped by design on local and staging
Observed in the B185-04 walk: after a pause on/off the log showed `newsletter.store_unknown` and no confirmation mail. B185-08 found this is not a pause bug.
- The mail is the newsletter double opt-in confirmation (`sendNewsletterConfirm`, `apps/backend/src/modules/notifications/customer-container.ts`), not the order confirmation. Order confirmations are not store-gated and were sent in the same walk.
- `newsletter.store_unknown`: the signup's store id has no `store_profile`. The seeded first store has none (seed-demo creates a profile only for store 2). Nothing is sent, by design.
- `newsletter.no_https_storefront`: even with a profile, a store whose `storefront_url` is not https gets no mail, because the confirm link must come from the store's own https URL. Local and staging over http therefore never send it.
- Pause handling is correct and already tested (`dispatch.unit.spec.ts`, "governance pause").
- Not changed here: `sendNewsletterConfirm` must not be loosened. Adding a seeded profile is **not cheap or safe** for the staging walk: it would need an https URL that the staging stack does not serve, and a fake https URL would send a link to a host that does not exist. Decision: staging walks treat `newsletter.store_unknown` / `no_https_storefront` as the expected result; the double opt-in is exercised by the e2e that provisions its own profile (`apps/storefront/e2e/support/admin.ts`), and a real send is checked once on the https staging domain at go-live.

## 3. Open items
| # | Item | Owner | Blocks launch? |
|---|---|---|---|
| 1 | Merge PR 199 (store rows evidence), then replace the draft stage-report-014 and reconcile P014-04..11 | lead | no |
| 2 | Cart create and second store key under load not measured | sonnet worker | no |
| 3 | Page TTFB baseline (needs storefront build and a Playwright browser) | CI e2e job | no |
| 4 | Regional supplier routing at runtime, translation-status UI not exercised | later stage | no |
| 5 | Newsletter confirmation real send on the https staging domain | go-live check | yes, one check |
| 6 | Seed-demo has no store_profile for the first store (known F-03/F-13) | backlog | no |
| 7 | Live activation of any store | owner approval | owner gate |
