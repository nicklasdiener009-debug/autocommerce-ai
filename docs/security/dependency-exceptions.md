# Dependency exceptions

Status: DRAFT (B123-09, 2026-12-12; snapshot B147-06, 2026-12-13). Needs lead review; the owner is informed through the security baseline.
Owner: CEO session (security); owner accepts any risk listed here.

Known audit findings we accept for now. No CI audit gate and no `npm audit` allowlist exist in this repository (`.github/workflows/` has only ci, stack-ci and e2e; no `audit` step), so there is nothing to allowlist. If an audit gate is added, it must read this list. No upgrades were made by this entry.

## Snapshot 2026-12-13 (B147-06)

Base: PR 120 head `30e923ff` (branch `claude/prompt-009-015-wave-2c`), Medusa 2.23.1. Commands: `pnpm audit --prod --json` and `pnpm audit --json` against the npm registry advisory endpoint (reachable through the sandbox proxy), `pnpm outdated -r --prod`.

| Scope | Packages | Critical | High | Moderate | Low |
|---|---|---|---|---|---|
| Production (`--prod`) | 1,069 | 0 | 0 | 0 | 0 |
| All, incl. dev | 1,507 | 0 | 0 | 1 | 0 |

- No high or critical advisory in production dependencies. Nothing to accept for prod.
- The one moderate finding is dev-only: EX-002 below.
- EX-001 (tar) does not apply to this base: `tar` is not in the lockfile while Medusa stays on 2.23.1. It returns if B114-11 (Medusa 2.23.2) merges; re-run the audit then.
- Freshness (prod, no upgrades made): all patch or minor updates within the same major, Medusa 2.23.1 -> 2.23.2 (held, see EX-001), `stripe` 23.2.0 -> 23.3.0, `nodemailer` 10.6.4 -> 10.6.6, `ioredis` 6.1.0 -> 6.1.1, `react-router-dom` 7.18.5 -> 7.18.7, `react-i18next` 18.0.1 -> 18.0.3, `@tanstack/react-query` 5.107.1 -> 5.108.7, `@medusajs/ui` 4.3.1 -> 4.3.2. One 0.x jump: `pdfkit` 0.16.0 -> 0.21.0 (invoice PDFs; 0.x minors may break layout, needs its own brief with the invoice PDF snapshot tests). Storefront production dependencies: none outdated.

## EX-002: glob 7.2.3 (moderate, dev only)

| Field | Value |
|---|---|
| Package | `glob@7.2.3` (transitive, test tooling) |
| Advisory | GHSA-c6wh-w8c3-cv3g, moderate: an absolute `ignore` pattern is silently bypassed when `root` is set. Vulnerable `<=14.0.5`, patched `>=14.0.6`. |
| Chain | `apps/backend` -> `jest@29.7.0` -> `@jest/core` -> `@jest/reporters` -> `glob@7.2.3` (only path `pnpm audit` reports). The existing override `glob@>=13.0.5 <14.0.6: 14.0.6` covers the 13.x line only, not 7.x. |
| Reachability | Dev only: jest uses it to find coverage files under our own checkout with patterns from our own config. No production process loads jest. No attacker-controlled pattern or root. |
| Verdict | Not reachable with untrusted input. Accept. |
| Fix path | jest 30 (see the jest 30 hold-back below; it brings glob 10.5.0, which is still in the vulnerable range), or an override to glob 14 for `@jest/reporters` (major jump from 7, untested). |
| Accepted by | Pending CEO review. Owner informed, not asked (dev only, no money or data path). |
| Review date | 2027-01-12, with EX-001. |

## EX-001: tar 7.5.24 (about 20 high advisories, fixed in tar >= 8.0.2)

| Field | Value |
|---|---|
| Package | `tar@7.5.24` (transitive, dev/build tooling) |
| Advisory ids | Not retrievable in the B123-09 session (GitHub advisory API is not reachable from the sandbox). Fill in from `pnpm audit --json` on the branch task/B114-11 or main after it merges. Do not guess ids. |
| Introduced by | Medusa 2.23.2 (B114-11, `adb8e330`), not on main before |
| Chain (from `pnpm-lock.yaml`) | `@medusajs/medusa` -> `@medusajs/bundler@2.23.2` (lock line 9250) -> `@vercel/nft@1.11.22` (9252) -> `@mapbox/node-pre-gyp@2.0.3` (12068) -> `tar@7.5.24` (9106) |
| Reachability evidence | (1) Lockfile: `tar` has exactly one dependent, `@mapbox/node-pre-gyp`, which has exactly one dependent, `@vercel/nft`, whose only dependent is `@medusajs/bundler`. (2) Code grep over `apps/` and `scripts/`: no import or require of `tar`, `@vercel/nft`, `@mapbox/node-pre-gyp` or `@medusajs/bundler`; the only `.tar` strings are in `scripts/org/cloud_setup.py` (Node tarball names, handled by Python, not by this package). (3) `@medusajs/bundler` is used by the `medusa build` and `start` build step, which runs on our own source. `@vercel/nft` imports node-pre-gyp only to find prebuilt binaries; node-pre-gyp uses `tar` only in its install, package and testpackage commands, which nft does not call (code read by B114-11). |
| Verdict | Not reachable at runtime with untrusted input. Tar extraction of attacker-controlled archives never happens in the backend, worker or storefront processes. GUESS-level on node-pre-gyp internals: confirmed by code read only, not by an executed test. |
| Residual risk | Low. A hostile archive would have to reach a build-time tool run by us. |
| Compensating control | Builds run from our own checkout in CI and on the VM; we never extract third-party archives with this tree. |
| Accepted by | Pending: CEO recommendation (B114-11 option a). Owner informed, not asked (no money, no data path). |
| Review date | 2027-01-12, or earlier when Medusa ships a release that updates `@vercel/nft` or `tar`, whichever comes first. On review, try dropping the exception and re-run `pnpm audit`. |
| Rejected options | Override `"@mapbox/node-pre-gyp>tar": "^8.0.2"` (untested major for that package). Staying on Medusa 2.23.1 (loses other fixes; kept as fallback). |

## Tracked follow-up: jest 30 hold-back (B114-11)

jest 30, @types/jest 30 and @swc/jest 0.2.39 were tried and held back:
- Heap OOM: `pnpm test:unit` (runInBand + coverage) ran out of memory at the default heap after 2m15s, exit 134. On jest 29, same container: 205/205 suites pass in 3m57s.
- With an 8 GB heap all 5,125 tests pass, but `stripe-checkout` branch coverage is 98.96 %, below its 99 % threshold. On jest 29 it passes.
- jest 30 does not clear the glob advisory (it brings glob 10.5.0 and minimatch 9/10 through babel-plugin-istanbul > test-exclude, still moderate).
- Next step (needs its own brief, sonnet): investigate memory (`workerIdleMemoryLimit` or drop runInBand), recheck coverage counting under istanbul 7, and consider a glob override instead. Review date: with EX-001.
