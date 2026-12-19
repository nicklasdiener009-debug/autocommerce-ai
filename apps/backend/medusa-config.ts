import { loadEnv, defineConfig } from "@medusajs/framework/utils"
import { assertLogHashSecret, isServerStart } from "./src/lib/privacy"
import { installAccessLogPrivacy } from "./src/lib/privacy/install"
import { assertStripeKeysForBoot } from "./src/modules/stripe-checkout/guard"
import { stripeOptionsFromEnv } from "./src/modules/stripe-checkout/client"
import { mailOptionsFromEnv } from "./src/modules/notifications/providers/email/options"
import { agentActionsMap } from "./src/lib/governance/agents"
import { assertPiiHashSecret } from "./src/lib/support/sender"
import { authTtlsFromEnv } from "./src/lib/auth/ttl"

loadEnv(process.env.NODE_ENV || "development", process.cwd())

// Cron schedules are written in UTC (IR-W2-108 L1). The Docker image pins
// TZ=UTC; this covers medusa develop/start on a host in another time zone.
// Set before any Date use; an explicit TZ in the environment still wins.
process.env.TZ ??= "UTC"

// Live-key guard (first-shopping-journey.md sections 1.4 and 9; B115-02):
// Stripe TEST mode (D-020). A live key anywhere in the environment stops
// startup unless AC_ALLOW_LIVE_PAYMENTS=true, AC_LIVE_PAYMENT_STORES is set
// and NODE_ENV and AC_ENVIRONMENT are both "production" (fail closed).
assertStripeKeysForBoot(process.env)

// Personal-data hash key (support sender check, contract 5.4): production
// refuses to start without a private PII_HASH_SECRET of 16+ characters.
assertPiiHashSecret(process.env)

// Log privacy (AG-015-05): production needs LOG_HASH_SECRET, and the HTTP
// access log never carries a raw IP, user agent or full referrer.
// Asserted only when the server starts (not for build, migrate or seed).
if (isServerStart()) {
  assertLogHashSecret(process.env)
}
installAccessLogPrivacy()

// Medusa delays webhook processing by 5 s (race protection) and retries 3
// times. Tests may shorten the delay; production keeps Medusa's default.
const webhookDelayMs = Number(process.env.PAYMENT_WEBHOOK_DELAY_MS || 5000)

const redisUrl = process.env.REDIS_URL

const authTtls = authTtlsFromEnv(process.env)

// Medusa labels its in-memory event bus and workflow engine "for development"
// and the Redis modules "for production". When REDIS_URL is set we use Redis;
// without it Medusa falls back to its in-memory defaults (local quick start only).
const redisModules = redisUrl
  ? [
      {
        resolve: "@medusajs/medusa/event-bus-redis",
        // removeOnFail: a failed job (e.g. a payment webhook after its last
        // retry) must not keep its payload, which holds personal data, in
        // Redis (security review B-02). Failures are still logged.
        // AC_EVENTS_QUEUE (B171-01): integration test runs set a queue per
        // process, so a delayed job (payment webhooks wait 5 s) left by one
        // run is never taken by another run's worker on another database.
        // Unset everywhere else: Medusa's default "events-queue".
        options: {
          redisUrl,
          jobOptions: { removeOnFail: true },
          ...(process.env.AC_EVENTS_QUEUE
            ? { queueName: process.env.AC_EVENTS_QUEUE }
            : {}),
        },
      },
      {
        resolve: "@medusajs/medusa/workflow-engine-redis",
        options: { redis: { redisUrl } },
      },
      {
        resolve: "@medusajs/medusa/locking",
        options: {
          providers: [
            {
              resolve: "@medusajs/medusa/locking-redis",
              id: "locking-redis",
              is_default: true,
              options: { redisUrl },
            },
          ],
        },
      },
    ]
  : []

module.exports = defineConfig({
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    redisUrl,
    // "shared" runs API and background work in one process (local dev).
    // Production runs two processes: "server" and "worker" (ADR-0002).
    workerMode:
      (process.env.MEDUSA_WORKER_MODE as "shared" | "worker" | "server") ||
      "shared",
    http: {
      storeCors: process.env.STORE_CORS!,
      adminCors: process.env.ADMIN_CORS!,
      authCors: process.env.AUTH_CORS!,
      jwtSecret: process.env.JWT_SECRET,
      jwtExpiresIn: authTtls.jwtExpiresIn,
      cookieSecret: process.env.COOKIE_SECRET,
    },
    // B119-03: explicit admin session lifetime (Medusa default 10 h).
    sessionOptions: { ttl: authTtls.sessionTtlMs },
  },
  admin: {
    disable: process.env.DISABLE_MEDUSA_ADMIN === "true",
  },
  modules: [
    ...redisModules,
    {
      resolve: "@medusajs/medusa/payment",
      options: {
        webhook_delay: webhookDelayMs,
        webhook_retries: 3,
        providers: [
          {
            // Provider id pp_stripe-checkout_stripe-checkout (section 6)
            resolve: "./src/modules/stripe-checkout",
            id: "stripe-checkout",
            options: stripeOptionsFromEnv(process.env),
          },
        ],
      },
    },
    {
      // Guest order access and processed Stripe event IDs (section 9)
      resolve: "./src/modules/order-access",
    },
    {
      // Guest order emails and operator alerts (order-notifications.md).
      // The `email` channel goes to our provider (SMTP to Mailpit in
      // dev/staging, noop by default); `feed` keeps Medusa's default local
      // provider for admin feed notifications.
      resolve: "@medusajs/medusa/notification",
      options: {
        providers: [
          {
            resolve: "./src/modules/notifications/providers/email",
            id: "ac-email",
            options: {
              ...mailOptionsFromEnv(process.env),
              channels: ["email"],
            },
          },
          {
            resolve: "@medusajs/medusa/notification-local",
            id: "local",
            options: {
              name: "Local Notification Provider",
              channels: ["feed"],
            },
          },
        ],
      },
    },
    {
      // Dispatch records: idempotency, retries, delivery status
      resolve: "./src/modules/notifications",
    },
    {
      // Catalogue import run reports (docs/architecture/catalogue-import.md)
      resolve: "./src/modules/catalogue-import",
    },
    {
      // Supplier registry (docs/architecture/supplier-pipeline.md section 3)
      resolve: "./src/modules/supplier",
    },
    {
      // Supplier product identity, provenance and match candidates
      // (docs/architecture/supplier-pipeline.md section 7)
      resolve: "./src/modules/supplier-catalogue",
    },
    {
      // Supplier sync runs, checkpoints, events, quality (supplier-pipeline.md section 11)
      resolve: "./src/modules/supplier-sync",
    },
    {
      // Supplier stock and cost offers, cost history, price alerts
      // (docs/architecture/supplier-pipeline.md sections 8 and 9)
      resolve: "./src/modules/supplier-offer",
    },
    {
      // Shared lifecycle events and approvals (product-lifecycle.md 5.1, 9)
      resolve: "./src/modules/lifecycle",
    },
    {
      // Product research candidates, scores, assumptions, reports
      // (docs/architecture/product-lifecycle.md section 5.2)
      resolve: "./src/modules/product-research",
    },
    {
      // Validation runs, results, attestations, cost inputs
      // (docs/architecture/product-lifecycle.md section 7.1)
      resolve: "./src/modules/product-validation",
    },
    {
      // Store profiles, launch packages, publication events
      // (docs/architecture/product-lifecycle.md section 7.2)
      resolve: "./src/modules/store-launch",
    },
    {
      // Measurement entries and fixed reports
      // (docs/architecture/product-lifecycle.md section 8.1)
      resolve: "./src/modules/commerce-analytics",
    },
    {
      // Operational exception queue, ExceptionPort (commerce-operations.md 4.6)
      resolve: "./src/modules/ops-exception",
    },
    {
      // Durable, insert-only admin mutation audit (B130-01)
      resolve: "./src/modules/admin-audit",
    },
    {
      // Finance ledger and reconciliation runs (commerce-operations.md 4.7, D-041)
      resolve: "./src/modules/finance-ledger",
    },
    {
      // Runtime governance: policy, autonomy, approvals, budgets, pauses;
      // implements GovernancePort under the key "governance"
      // (docs/architecture/commerce-operations.md section 6)
      resolve: "./src/modules/governance",
      options: { agent_actions: agentActionsMap() },
    },
    {
      // Support cases, messages, case history, versioned knowledge
      // (docs/architecture/commerce-operations.md sections 5.1-5.3)
      resolve: "./src/modules/support",
    },
    {
      // Supplier orders, submissions, shipments and tracking
      // (docs/architecture/commerce-operations.md sections 4.4 and 4.5)
      resolve: "./src/modules/supplier-order",
    },
    {
      // Privacy requests and storefront intake contacts (AG-010-02,
      // docs/architecture/commerce-operations.md section 5, owner prompt 28/37)
      resolve: "./src/modules/privacy-request",
    },
    {
      // Runtime commerce CEO: objectives, decisions, operating cycles,
      // learning records, reports (commerce-operations.md 6.7, 6.8)
      resolve: "./src/modules/commerce-ceo",
    },
    {
      // marketing plans, campaigns, consent, attribution (AG-013-02, simulation only)
      resolve: "./src/modules/marketing-ops",
    },
    {
      // Sequential gap-free VAT invoices and credit notes (AG-009-10)
      resolve: "./src/modules/invoicing",
    },
    {
      // Risk assessments, returns and governed TEST refund requests
      // (docs/architecture/commerce-operations.md sections 4.1 and 4.8)
      resolve: "./src/modules/post-purchase",
    },
    {
      // Price proposals, history, alerts, competitor observations, experiment
      // designs (docs/architecture/commerce-operations.md section 7.3)
      resolve: "./src/modules/pricing",
    },
    {
      // Order operations state, transitions, event dedupe, fulfilment notices
      // (docs/architecture/commerce-operations.md sections 4.1, 2.4 and 4.8)
      resolve: "./src/modules/order-ops",
    },
    {
      // Store registry, provisioning and localisation status; extends
      // store_launch's store_profile (commerce-operations.md section 9.2)
      resolve: "./src/modules/store-registry",
    },
  ],
})
