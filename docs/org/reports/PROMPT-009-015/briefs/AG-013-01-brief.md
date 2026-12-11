# AG-013-01 brief: marketing channel adapters and SEO checks (pure)

Status: authoritative
Owner: CEO

Stage PROMPT-013 (owner prompt sections 64, 65, 67). Common rules: [AG-0915-00-common-rules.md](AG-0915-00-common-rules.md). Risk: medium. Reviewer: Sonnet review. Checklist rows: P013-01..P013-03.

## Goal
A channel adapter framework that can never spend money or claim to be live, with deterministic mock adapters and a contract suite, a campaign state machine that handles ambiguous provider answers safely, and SEO checks that find real problems without crawling anything external.

## Contract
[commerce-operations.md](../../../../architecture/commerce-operations.md) sections 1-3, 4.3 (error outcome model to mirror), 6.1 (`campaign.activate`), 8.1, 8.2, 11.

## Owned paths
`apps/backend/src/lib/marketing-channels/` (`types.ts`, `states.ts`, `errors.ts`, `mock.ts`, `__tests__/adapter-contract.ts`), `apps/backend/src/lib/seo/` (`metadata.ts`, `canonical.ts`, `sitemap.ts`, `structured-data.ts`, `links.ts`, `duplicates.ts`, `index.ts`), tests beside them. No module, no migration, no route, no wiring commit.

## Deliverables
1. Adapter types and capability declarations as 8.1; unsupported capability throws `capability_unsupported`; errors with outcomes `definitely_not_sent | maybe_sent | rejected | invalid_response`; provider responses validated with zod.
2. Mock adapters for google_ads, meta_ads, tiktok_ads, email, product_feed, deterministic and scriptable (accept, reject, timeout after create, delayed spend reporting, status drift), all stamped `kind: "mock"`. Every adapter method that would spend or publish takes an `Authorization` from `src/lib/ops/governance-port.ts` and refuses anything but `allow`.
3. Campaign state machine as 8.1 with property tests (no path from `draft` to `active` that skips `approved`; `maybe_sent` always leads to `reconciliation_required`; terminal states have no exits) and a duplicate-creation guard keyed by a stable campaign idempotency key.
4. SEO checks as 8.2 over supplied data (product records, locale metadata, a page graph): codes, severities, per-locale completeness for nl, de, en; JSON-LD Product built only from existing facts (no ratings, reviews or availability that is not verified); duplicate detection by word shingles with a documented threshold. Unit tests with fixtures for each finding code.
5. Coverage target 95 % lines and branches for both folders.

## Out of scope
Campaign storage, consent, attribution, budgets (wave 2 with PROMPT-008), real providers, writing to the storefront.

## Base
Branch `task/AG-013-01-channels-seo` from `claude/prompt-009-015-phase-zero` (head named in the lead's message).
