# Verification spike for the approved stack (V-1 to V-11)

Status: record
Owner: CTO (AG-001-08)
Task: T-001-08 · Prompt: PROMPT-001 · Date: 2026-11-26
Scope: checks the claims in [technology-stack-evaluation.md §10](technology-stack-evaluation.md#10-items-to-verify-after-approval) against primary sources and a throwaway install. It changes no decision; results that touch an approved decision are listed as owner decisions in [§3](#3-owner-decisions-raised).

## 1. Summary

| ID | Claim | Result | Effect on the approved stack |
|---|---|---|---|
| V-1 | Medusa requirements, Node 26, S3/Stripe/auth/OTel/Jest | **PASS** (with a licence finding) | Node 26 stays. Medusa's licence is no longer pure MIT since v2.19.0: owner decision OD-2 |
| V-2 | Worker mode and workflow engine: retries, timeouts, failed-run visibility | **PASS** | None |
| V-3 | Maintained Next.js starter compatible with current Medusa | **PASS, with a change** | The standalone starter is deprecated; use Medusa's `dtc-starter` monorepo as the reference instead |
| V-4 | Footprint of the full stack; Arm images | **PASS** for images and footprint on x86_64; Arm runtime **BLOCKED** (no Arm machine) | None |
| V-5 | Next.js caching and revalidation self-hosted behind Cloudflare | **PASS** locally on Node 26; Cloudflare part **BLOCKED** (needs an account) | None; edge cache needs a purge or short TTL (see §2) |
| V-6 | pgvector in our Postgres image | **PASS** (Arm image published); install **BLOCKED** (Docker Hub rate limit, no apt) | None; only relevant if vector search is approved |
| V-7 | Admin MFA options | **PASS** (native TOTP + recovery codes, tested) | None; fallback not needed |
| V-8 | 1-core Linux runner for private repos on GitHub Free | **PASS, with limits** | Use it only for light jobs (15-minute cap, no Docker) |
| V-9 | Oracle sign-up terms and Always Free in the EU | **PASS** for terms; regional capacity **BLOCKED** (needs an account) | Owner action at go-live: sign-up needs a phone number and a credit card (not charged) |
| V-10 | Cloudflare Free plan for DNS, CDN and proxying a store | **PASS, with conditions** | Card data must never be collected on our pages; no video or bulk large files through the CDN |
| V-11 | Separate customer accounts per storefront | **FAIL** | Not native in Medusa: owner decision OD-1 |

Overall: the approved stack holds. Two results need the owner (OD-1, OD-2). Nothing found requires a paid service.

## 2. Evidence per item

Environment: cloud container, x86_64, 4 vCPU, 16 GB RAM. Throwaway install in a scratch directory outside the repository (deleted with the session). Medusa `2.23.0` (npm `latest`, published 2026-11-20), PostgreSQL 16.15 and Redis (local packages), Node `22.23.5` and `26.13.1`. No accounts were created and no real credentials were used: Stripe and S3 providers were loaded with placeholder values only. All sources accessed 2026-11-26.

### V-1 Medusa requirements, Node version, providers — PASS

- **Node.** Medusa's installation guide requires "Node.js v22.22.0+ (LTS versions only)" ([M1]); npm `@medusajs/medusa@2.23.0` declares `engines.node >=22.22.0`. Node 26 is LTS ("Lithium", 26.13.1 released 2026-11-10, per nodejs.org/dist/index.json). **Test:** the built Medusa 2.23.0 server started on Node 26.13.1 in production mode, `/health` returned `OK` and the admin returned HTTP 200, with no errors in the log. → keep Node 26.
- **Postgres + Redis.** `medusa db:migrate` created 151 tables on PostgreSQL 16. The Redis event bus, Redis workflow engine and Redis locking provider all loaded and served requests (see V-2).
- **S3 file provider.** `@medusajs/medusa/file-s3` (MIT) supports S3-compatible APIs ("such as MinIO or DigitalOcean Spaces", [M2]); it loaded with a placeholder endpoint. A real R2 upload was not tested (needs an account).
- **Stripe provider.** `@medusajs/medusa/payment-stripe` (MIT, [M3]) loaded with a placeholder key; it needs a secret key and, when deployed, a webhook secret.
- **Auth module.** Email/password, Google and GitHub providers, and MFA ([M4]); see V-7.
- **OpenTelemetry.** "As of Medusa v2.11.0, OpenTelemetry dependencies are installed by default" ([M5]); `@opentelemetry/sdk-node` and OTLP exporters are present in the install. Not exercised against a collector.
- **Jest test utilities.** `@medusajs/test-utils@2.23.0` (MIT) is installed; the starter ships `test:unit`, `test:integration:http` and `test:integration:modules` scripts. Not executed in this spike.
- **Licence finding (new).** Up to `2.18.0` the `@medusajs/medusa` package was MIT. From `2.19.0` (2026-08-13) `@medusajs/medusa` and `@medusajs/framework` say "SEE LICENSE IN LICENSE": the repository is MIT **except** the Enterprise Edition materials `@medusajs/rbac`, `@medusajs/auth-oidc` (SSO) and `@medusajs/audit`, which are proprietary and need a commercial agreement ([M6], [M7]). These three packages are installed as dependencies of `@medusajs/medusa@2.23.0`, but the features are gated by a signed licence key (`MEDUSA_LICENSE_KEY`, verified in `@medusajs/utils/dist/license`). The spike ran without a key and nothing failed. The licence also says that "enabling any Enterprise feature flag constitutes a representation that you hold a valid commercial agreement". We do not need these features now (one admin, D-014). See OD-2.

### V-2 Worker mode and workflow engine — PASS

Docs: the instance runs in `shared` mode by default, or as separate `server` and `worker` instances for production ([M8]). Steps accept `maxRetries` and `retryInterval` ([M9]); workflows and steps accept a `timeout` in seconds, which fails the workflow but "doesn't stop the execution of a step in progress" ([M10]); `store: true` with `retentionTime` keeps executions in the database and requires the Redis workflow engine ([M11], [M12]); long-running workflows use `async` steps ([M13]).

Test (throwaway workflows, one server and one worker process, Redis workflow engine):

| Workflow | Configuration | Result |
|---|---|---|
| `spike-retry` | step fails twice, then succeeds; `maxRetries: 2`, `retryInterval: 1` | `done`: step `attempts 3, failures 2`. Retries were executed by the **worker** process |
| `spike-timeout` | step sleeps 5 s, `timeout: 2` | step state `timeout`, workflow `reverted` |
| `spike-fail` | step always fails, `maxRetries: 1` | `reverted`, error logged by the worker |

Failed and successful runs are visible through `GET /admin/workflows-executions` (returned `spike-retry: done`, `spike-timeout: reverted`) and the `workflow_execution` table. **Caveat:** a timed-out step keeps running, so AI and supplier steps must be idempotent and should enforce their own HTTP timeouts. Trigger.dev/Inngest are not needed.

### V-3 Next.js starter — PASS, with a change

"Since Medusa v2.14.0, the Next.js Starter storefront is installed in a monorepo with the Medusa application … The standalone Next.js Starter Storefront is now deprecated" ([M14]). The standalone starter still pins Next.js `15.3.9` and says Node "less than v25" ([M14], [M15]). `create-medusa-app@2.23.0` now clones `medusajs/dtc-starter`, a **pnpm + Turborepo** monorepo (`apps/backend` on Medusa 2.23.0, `apps/storefront` on Next.js 16.3.8 with `@medusajs/js-sdk@2.23.0`, root `engines.node >=22.23.4`) ([G1]). That layout matches our approved monorepo, so the skeleton should follow `dtc-starter` as its reference, not the deprecated standalone repo. The Node "< v25" limit belongs to the deprecated Next.js 15 starter; Next.js 16.3.8 ran on Node 26 (V-5).

### V-4 Footprint and Arm images — PASS (Arm runtime BLOCKED)

Arm64 images are published for every planned service (registry manifests / Docker Hub API): `postgres:17` (arm64/v8, updated 2026-11-24), `redis:7` (arm64/v8), `node:26-bookworm-slim` and `node:24-bookworm-slim` (arm64/v8), `pgvector/pgvector:pg17` (arm64), `caddy:2` (arm64). Every native npm binary in the install (`@swc/core`, `rolldown`, `rollup`, `lightningcss`, `@tailwindcss/oxide`, `msgpackr-extract`, `sharp`, `esbuild`) has a published `linux-arm64` build.

Measured resident memory on x86_64 after warm-up requests (production build, idle store, empty catalogue):

| Process | RSS |
|---|---|
| Medusa, `shared` mode with admin (Node 26) | ~390 MB |
| Medusa, `server` + `worker` processes (Node 22) | ~560 MB |
| PostgreSQL 16 (all backends; over-counts shared buffers) | ~220–350 MB |
| Redis | ~7 MB |
| Next.js 16 `next start` (Node 26) | ~120 MB |

Total ≈ 1.1 GB against the Oracle A1's 12 GB, so TS-3 (VM too small) stays low. Not measured: an Arm CPU (no Arm machine or emulation available here), a real catalogue, and load. Re-measure on the VM at go-live.

### V-5 Next.js caching self-hosted — PASS (Cloudflare part BLOCKED)

Next.js docs: ISR and caching use a server cache on local disk, which "works automatically for a single self-hosted `next start` instance with persistent local disk"; multiple instances need a shared `cacheHandler` such as Redis ([N1]). Test on Node 26.13.1 with Next.js 16.3.8 and React 19.0.5:

- ISR page (`revalidate = 60`): `x-nextjs-cache: HIT`, `Cache-Control: s-maxage=60, stale-while-revalidate=31535940`.
- Dynamic page (reads cookies): `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`.
- `revalidatePath('/isr')` from a route handler: the next request served a freshly generated page (timestamp changed from 00:49:55 to 00:50:02).

Not tested: Cloudflare in front (needs an account). Consequence for the design: `revalidatePath` purges only the Next.js cache, not Cloudflare's edge, so either keep edge TTLs short for HTML or call Cloudflare's purge-by-URL API after a revalidation. One storefront instance on the VM needs no shared cache handler.

### V-6 pgvector — PASS (install BLOCKED)

`pgvector/pgvector:pg17` publishes amd64 and arm64 images. Installing it here was blocked: Docker Hub returned `429 Too Many Requests` for unauthenticated pulls and the container has no apt mirror. This is only needed if vector search is approved (AI budget is $0, D-014). Fallback unchanged: use the official pgvector image.

### V-7 Admin MFA — PASS

Medusa's auth module has MFA since v2.15.5, with a `totp` provider and single-use `recovery_code`s, and custom providers (e.g. email codes) can be added ([M4]). It needs `AUTH_MFA_ENCRYPTION_KEY`. **Test:** an admin enrolled a TOTP factor (`POST /auth/mfa/factors`), verified it with a computed code (`status: enabled`), and the next email/password login returned `mfa_required: true` with a TOTP challenge (`max_attempts: 5`). Not checked: a setting that forces every admin to enrol; while the owner is the only admin this is a runbook rule. The OIDC fallback is now an Enterprise package (V-1), but it is not needed.

### V-8 GitHub 1-core runner — PASS, with limits

"Single-CPU GitHub-hosted runners are available in both public and private repositories" (label `ubuntu-slim`: 1 CPU, 5 GB RAM, 14 GB SSD, x64) ([H1], [H2]). Limits: "the job timeout for single-CPU runners is 15 minutes"; the job runs inside an unprivileged container, so Docker-in-Docker is unsupported; GitHub says they "are not suitable for typical heavyweight CI/CD builds" ([H2]). Price: $0.002/min vs $0.006/min for 2-core Linux ([H3]); GitHub Free includes $12/month of compute, about 6,000 slim minutes or 2,000 2-core minutes (our arithmetic), and usage is blocked, not billed, when it runs out without a payment method ([H4]). → run docs checks, lint and type checks on `ubuntu-slim`; keep tests that need Postgres/Redis service containers on `ubuntu-latest`.

### V-9 Oracle Cloud terms — PASS (regional capacity BLOCKED)

- Sign-up: "most users need a mobile phone number and a credit card to create an account"; "Your credit card will not be charged unless you upgrade your account" ([O1]). After the 30-day trial, "There is no interruption to the availability of the Always Free Resources" ([O1]).
- Allowance: Ampere A1 "1,500 OCPU hours and 9,000 GB hours per month" (2 OCPU, 12 GB), 200 GB block storage, 10 TB outbound data; instances "must" be in the home region; idle instances may be reclaimed when CPU, network and memory stay under 20% over 7 days ([O2]). Our evaluation already used these figures. Secondary reporting says the allowance was halved from 4 OCPU / 24 GB around 15 June 2026 without announcement ([O3]); if an account holds more than the free amount at the end of the trial, A1 instances are disabled and deleted after 30 days ([O1]).
- Capacity: Oracle only says "out of host capacity" is "a temporary lack of Always Free shapes in your home region" ([O2]); one 2026 user report describes A1 capacity as unavailable in Tokyo ([O4]). EU (Frankfurt/Amsterdam) capacity cannot be checked without an account. Owner action at go-live: the owner signs up, picks the EU home region once (it cannot be changed), and stays within 2 OCPU / 12 GB.

### V-10 Cloudflare Free plan — PASS, with conditions

The Self-Serve Subscription Agreement (last updated 12 Sep 2025) has no ban on commercial or e-commerce sites; the old §2.8 is gone ([C1], [C2]). Two conditions apply to a store:

1. §2.2.1(h): customers may not "process or collect personal or business credit card information on any web property that is receiving Free Services" ([C1]). The terms do not say whether an embedded Stripe iframe counts. Safest reading: card data never touches our pages. Use Stripe's hosted Checkout (redirect to stripe.com) for the first store, or confirm with Cloudflare before using embedded Stripe Elements.
2. CDN terms (Service-Specific Terms, last updated 28 Sep 2026): non-Enterprise plans must use paid services such as Stream or Images "to serve video and other large files via the CDN", and Cloudflare may limit a site that serves "a disproportionate percentage of pictures" ([C3]). Serve product images from R2 (its own free allowance, [S13]) and do not stream video through the free CDN.

### V-11 Separate customer accounts per storefront — FAIL

Schema after migration: `customer` has a unique index on `(email, has_account) WHERE deleted_at IS NULL`, and `provider_identity` is unique on `(entity_id, provider)`. There is no link between customers and sales channels. **Test:** two sales channels ("Store A", "Store B"), each with its own publishable key. Registering `shopper@spike.local` in Store A succeeded; the same email in Store B returned `{"type":"unauthorized","message":"Identity with email already exists"}`. A second email/password provider instance (`emailpass_storeb`) created a separate identity, but its register flow errored (`Cannot read properties of undefined (reading 'provider_metadata')`), and the customer email index would still block a second account.

So Medusa gives one registered account per email across all stores. This also leaks that the stores are linked (Store B tells a shopper the email already exists). Guest checkout is unaffected: guest customers (`has_account = false`) are not unique per email. See OD-1.

## 3. Owner decisions raised

These change an approved or delegated decision, so they went to the owner's approvals thread. The spike did not change them.

**Outcome (2026-11-26 00:53 UTC):** decided in the approvals thread under the owner's delegation for stack questions (00:36 UTC); the owner may override. OD-1: option A (guest checkout only for the first stores; store-scoped accounts later), replacing D-014 #5. OD-2: option A (accept current Medusa releases; never set a Medusa licence key or enable Enterprise features; build our own audit log). The CEO records them in the decision register.

**OD-1. Customer accounts per store (D-014 #5, V-11 FAIL).**

| Option | Effect |
|---|---|
| A. **Guest checkout only for the first store(s)**; build store-scoped accounts later in the `storefront` module *(recommended)* | Native Medusa, no custom auth, stores stay independent; order lookup by email link. Accounts become a later product task |
| B. Build store-scoped accounts now | Custom auth provider that namespaces identities per store, plus a workaround for the customer email index; touches checkout and needs its own security review |
| C. One shared account across all stores | Native, but stores are visibly linked, against D-014 #5 |

**OD-2. Medusa licence (D-010, "MIT core").** Since v2.19.0 Medusa ships three proprietary Enterprise packages (RBAC, OIDC SSO, audit logs) inside the normal install, gated by a licence key. The rest stays MIT. Recommended: **accept**, with the rule "never set `MEDUSA_LICENSE_KEY`, never enable Enterprise feature flags, and build our own audit log". Alternative: pin Medusa 2.18.x (the last pure-MIT release), which loses security fixes. Legal reading of whether merely installing the inactive packages is "use" is not settled here.

Also for the owner's awareness, not a decision: the Oracle sign-up needs a credit card (not charged) and a phone number (V-9), and the first store should use Stripe-hosted Checkout because of Cloudflare §2.2.1(h) (V-10).

## 4. Follow-ups for other tasks

- Skeleton (T-001-07): follow `medusajs/dtc-starter` (pnpm + Turborepo, Medusa 2.23.0, Next.js 16.3.8); pin Node 26; Medusa needs React 19 (`react-dom ^19.3.1` peer) in the backend.
- CI: `ubuntu-slim` for docs, lint and type checks; `ubuntu-latest` for tests with service containers.
- Production config: `workerMode` server/worker split, Redis event bus, workflow engine and locking modules, `AUTH_MFA_ENCRYPTION_KEY`, idempotent workflow steps with their own timeouts.
- Go-live checklist: re-measure memory on the Arm VM; Cloudflare cache rule plus purge after revalidation; R2 for images.

## 5. Sources

Accessed 2026-11-26. Medusa docs were read from the documentation source in the Medusa repository (`www/apps/...` on the `develop` branch), because docs.medusajs.com is not reachable from this container.

- [M1] Medusa Docs, Installation (`book/app/learn/installation`): https://docs.medusajs.com/learn/installation
- [M2] Medusa Docs, S3 File Module Provider: https://docs.medusajs.com/resources/infrastructure-modules/file/s3
- [M3] Medusa Docs, Stripe Module Provider: https://docs.medusajs.com/resources/commerce-modules/payment/payment-provider/stripe
- [M4] Medusa Docs, Auth Module and Multi-Factor Authentication: https://docs.medusajs.com/resources/commerce-modules/auth/mfa
- [M5] Medusa Docs, Instrumentation: https://docs.medusajs.com/learn/debugging-and-testing/instrumentation
- [M6] Medusa repository LICENSE: https://github.com/medusajs/medusa/blob/develop/LICENSE
- [M7] Medusa repository ENTERPRISE-LICENSE.md: https://github.com/medusajs/medusa/blob/develop/ENTERPRISE-LICENSE.md
- [M8] Medusa Docs, Worker Mode: https://docs.medusajs.com/learn/production/worker-mode
- [M9] Medusa Docs, Retry Failed Steps: https://docs.medusajs.com/learn/fundamentals/workflows/retry-failed-steps
- [M10] Medusa Docs, Workflow Timeout: https://docs.medusajs.com/learn/fundamentals/workflows/workflow-timeout
- [M11] Medusa Docs, Store Workflow Executions: https://docs.medusajs.com/learn/fundamentals/workflows/store-executions
- [M12] Medusa Docs, Redis Workflow Engine Module: https://docs.medusajs.com/resources/infrastructure-modules/workflow-engine/redis
- [M13] Medusa Docs, Long-Running Workflows: https://docs.medusajs.com/learn/fundamentals/workflows/long-running-workflow
- [M14] Medusa Docs, Next.js Starter Storefront: https://docs.medusajs.com/resources/nextjs-starter
- [M15] Medusa Docs, troubleshooting "Issues when installing with Node v25+" (`troubleshooting/_sections/create-medusa-app-errors/nextjs-node-25.mdx`)
- [G1] medusajs/dtc-starter `package.json`, `apps/backend/package.json`, `apps/storefront/package.json`: https://github.com/medusajs/dtc-starter
- [N1] Next.js Docs, Self-Hosting: https://nextjs.org/docs/app/guides/self-hosting
- [H1] GitHub Changelog, 1 vCPU Linux runner generally available (2026-01-22): https://github.blog/changelog/2026-01-22-1-vcpu-linux-runner-now-generally-available-in-github-actions/
- [H2] GitHub Docs, GitHub-hosted runners: https://docs.github.com/en/actions/reference/runners/github-hosted-runners
- [H3] GitHub Docs, Actions runner pricing: https://docs.github.com/en/billing/reference/actions-runner-pricing
- [H4] GitHub Docs, GitHub Actions billing: https://docs.github.com/en/billing/concepts/product-billing/github-actions
- [O1] Oracle, Free Tier overview: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm
- [O2] Oracle, Always Free Resources: https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm
- [O3] InfoQ, Oracle Cloud free tier limits (2026-07-03, secondary): https://www.infoq.com/news/2026/07/oracle-cloud-free-tier-limits/
- [O4] User report, Oracle free tier in 2026 (2026-08-02, anecdotal): https://draft-publish.com/articles/is-oracle-clouds-free-tier-still-worth-it-in-2026--0c75b5b7
- [C1] Cloudflare Self-Serve Subscription Agreement: https://www.cloudflare.com/en-ca/terms/
- [C2] Cloudflare blog, "Goodbye, section 2.8": https://blog.cloudflare.com/updated-tos/
- [C3] Cloudflare Service-Specific Terms, Application Services (CDN): https://www.cloudflare.com/en-ca/service-specific-terms-application-services/
- [S13] Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/
- Package metadata: npm registry (`@medusajs/*`, `next`, `create-medusa-app`), Node.js release index https://nodejs.org/dist/index.json, Docker Hub tag API.

[M1]: https://docs.medusajs.com/learn/installation
[M2]: https://docs.medusajs.com/resources/infrastructure-modules/file/s3
[M3]: https://docs.medusajs.com/resources/commerce-modules/payment/payment-provider/stripe
[M4]: https://docs.medusajs.com/resources/commerce-modules/auth/mfa
[M5]: https://docs.medusajs.com/learn/debugging-and-testing/instrumentation
[M6]: https://github.com/medusajs/medusa/blob/develop/LICENSE
[M7]: https://github.com/medusajs/medusa/blob/develop/ENTERPRISE-LICENSE.md
[M8]: https://docs.medusajs.com/learn/production/worker-mode
[M9]: https://docs.medusajs.com/learn/fundamentals/workflows/retry-failed-steps
[M10]: https://docs.medusajs.com/learn/fundamentals/workflows/workflow-timeout
[M11]: https://docs.medusajs.com/learn/fundamentals/workflows/store-executions
[M12]: https://docs.medusajs.com/resources/infrastructure-modules/workflow-engine/redis
[M13]: https://docs.medusajs.com/learn/fundamentals/workflows/long-running-workflow
[M14]: https://docs.medusajs.com/resources/nextjs-starter
[M15]: https://docs.medusajs.com/resources/nextjs-starter
[G1]: https://github.com/medusajs/dtc-starter
[N1]: https://nextjs.org/docs/app/guides/self-hosting
[H1]: https://github.blog/changelog/2026-01-22-1-vcpu-linux-runner-now-generally-available-in-github-actions/
[H2]: https://docs.github.com/en/actions/reference/runners/github-hosted-runners
[H3]: https://docs.github.com/en/billing/reference/actions-runner-pricing
[H4]: https://docs.github.com/en/billing/concepts/product-billing/github-actions
[O1]: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm
[O2]: https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm
[O3]: https://www.infoq.com/news/2026/07/oracle-cloud-free-tier-limits/
[O4]: https://draft-publish.com/articles/is-oracle-clouds-free-tier-still-worth-it-in-2026--0c75b5b7
[C1]: https://www.cloudflare.com/en-ca/terms/
[C2]: https://blog.cloudflare.com/updated-tos/
[C3]: https://www.cloudflare.com/en-ca/service-specific-terms-application-services/
[S13]: https://developers.cloudflare.com/r2/pricing/
