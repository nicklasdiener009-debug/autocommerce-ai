import {
  EMAIL_EVENTS_PATH,
  emailEventsRateLimit,
} from "./hooks/email-events/route"
import {
  authenticate,
  defineMiddlewares,
  type MedusaNextFunction,
  type MedusaRequest,
  type MedusaResponse,
} from "@medusajs/framework/http"
import { ADMIN_AC_PATH, liveAdminActor } from "./admin/ac/live-actor"
import { AUDITED_METHODS, adminMutationAudit } from "./admin/ac/audit"
import {
  adminWriteAudit,
  liveAdminUser,
  passwordPolicy,
  refuseApiKeyIdentityWrite,
  refuseApiKeyMoneyWrite,
} from "./guards/admin-auth"
import {
  blockStorePaymentCreation,
  hideCompletedCart,
  rejectMetadata,
  requireOwnOrder,
  validateLineQuantity,
} from "./guards/store-hardening"
import {
  cartCreateRateLimit,
  capCatalogueLimit,
} from "./guards/store-read-limits"
import {
  isAdminOrderCancelPath,
  refusePaidOrderCancel,
} from "./guards/paid-order-cancel"
import {
  authFailureLimit,
  authIpRateLimit,
  capCartLines,
  capStorePagination,
  storeCartCreateRateLimit,
  storeCartWriteRateLimit,
  storePromotionRateLimit,
  validateCartCreateItems,
} from "./guards/public-abuse"
import { refuseCartEditWhilePaying } from "./guards/cart-payment-pending"
import {
  refuseCoreAdminPasswordReset,
  refuseCoreInviteIssue,
  refuseCoreSecretApiKeyCreate,
} from "./guards/api-key-step-up"
import {
  PAYMENT_WEBHOOK_MATCHER,
  STRIPE_WEBHOOK_BODY_LIMIT,
  STRIPE_WEBHOOK_PATH,
  stripeWebhookRouteGuard,
} from "./guards/stripe-webhook"
import {
  BODY_LIMIT,
  IMPORT_PATH,
  catalogueImportRateLimit,
} from "./admin/ac/catalogue-import/shared"
import {
  SUPPLIERS_PATH,
  SYNC_BODY_LIMIT,
  supplierAdminRateLimit,
} from "./admin/ac/suppliers/shared"
import {
  APPROVALS_PATH,
  LIFECYCLE_PATH,
  lifecycleAdminRateLimit,
} from "./admin/ac/lifecycle/shared"
import {
  RESEARCH_PATH,
  researchAdminRateLimit,
} from "./admin/ac/research/shared"
import {
  VALIDATION_PATH,
  validationAdminRateLimit,
} from "./admin/ac/validation/shared"
import { ALERTS_PATH } from "./admin/ac/alerts/route"
import { MONITORING_PATH } from "./admin/ac/monitoring/route"
import { OVERVIEW_PATH, overviewRateLimit } from "./admin/ac/overview/route"
import {
  LAUNCH_PATH,
  launchAdminRateLimit,
  STORES_PATH,
  storesAdminRateLimit,
} from "./admin/ac/launch/shared"
import { requestIdMiddleware } from "../lib/request-context"
import { refuseStoreCartPromotion } from "./guards/promotion-price-floor"
import { clientIpKey, envInt, rateLimit } from "../lib/rate-limit"
import { preReleaseCancelStock } from "./guards/stock-release-cancel"
import { orderMoneyLock } from "./guards/order-money-lock"
import { refuseHeldPaymentRefund } from "./guards/refund-hold"
import { guestCustomerLock } from "./guards/guest-customer-lock"
import {
  CUSTOMER_ACCOUNT_PATHS,
  refuseCustomerAccounts,
} from "./guards/customer-accounts"
import { storeResponseFilter } from "./guards/store-response-filter"
import { READY_PATH, readyRateLimit } from "./ready/shared"
import {
  MEASUREMENT_PATH,
  measurementAdminRateLimit,
} from "./admin/ac/measurement/shared"
import {
  addStoreToPricingContext,
  rejectAdminPriceListWrites,
  rejectSalesChannelChange,
  requireKeyChannelOnCartCreate,
  requireLineProductAvailableOnRaise,
  requireVariantInCartChannel,
  STORE_PRICED_ROUTES,
} from "../lib/store-pricing"
import {
  guardChannelProducts,
  guardKeyChannels,
  guardProductBatch,
  guardProductCreate,
  guardProductUpdate,
  guardVariantCreate,
  rejectManualWorkflowRuns,
  rejectPricePreferenceWrites,
  rejectMedusaProductImport,
} from "./guards/store-channels"
import { FINANCE_PATH, financeAdminRateLimit } from "./admin/ac/finance/shared"
import {
  EXCEPTIONS_PATH,
  exceptionsAdminRateLimit,
} from "./admin/ac/exceptions/shared"
import {
  GOVERNANCE_PATH,
  governanceAdminRateLimit,
} from "./admin/ac/governance/shared"
import { SUPPORT_PATH, supportAdminRateLimit } from "./admin/ac/support/shared"
import {
  STORE_REGISTRY_PATH,
  storeRegistryAdminRateLimit,
} from "./admin/ac/store-registry/shared"
import {
  STOREFRONT_CONFIG_PATH,
  storefrontConfigRateLimit,
} from "./store/ac/storefront-config/shared"
import {
  SUPPLIER_ORDERS_PATH,
  supplierOrdersAdminRateLimit,
} from "./admin/ac/supplier-orders/shared"
import { PRICING_PATH, pricingAdminRateLimit } from "./admin/ac/pricing/shared"
import {
  ORDER_OPS_PATH,
  orderOpsAdminRateLimit,
} from "./admin/ac/order-ops/shared"
import {
  PRIVACY_REQUESTS_PATH,
  privacyAdminRateLimit,
} from "./admin/ac/privacy-requests/shared"
import {
  CONTACT_BODY_LIMIT,
  SUPPORT_CONTACT_PATH,
} from "./store/ac/support/shared"
import { SELF_SERVICE_PATHS } from "./store/ac/self-service/shared"
import {
  STORE_READ_CACHE_PATHS,
  storeReadCacheMiddleware,
} from "./guards/store-read-cache"
import { SELF_SERVICE_BODY_LIMIT } from "../lib/self-service"
import {
  COMMERCE_CEO_PATH,
  commerceCeoAdminRateLimit,
} from "./admin/ac/commerce-ceo/shared"
import {
  MARKETING_PATH,
  marketingAdminRateLimit,
} from "./admin/ac/marketing/shared"
import {
  POST_PURCHASE_PATH,
  postPurchaseAdminRateLimit,
} from "./admin/ac/post-purchase/shared"

const monitoringAdminRateLimit = rateLimit({
  name: "monitoring_admin_ip",
  limit: () => envInt("MONITORING_ADMIN_RATE_LIMIT", 60),
  failMode: "closed",
  key: (req) => clientIpKey(req),
})

/**
 * Custom middlewares (first-shopping-journey.md section 9). The functions live
 * in ./guards; this file is the single place that wires them to routes.
 */
/** F-01 runs only for POST /admin/orders/:id/cancel, under the order lock. */
const paidCancelInsideLock = (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) =>
  req.method === "POST" && isAdminOrderCancelPath(req.originalUrl ?? req.path)
    ? refusePaidOrderCancel(req, res, next)
    : next()

/** B135-08 M1: lower supplier stock before the cancel releases reservations. */
const stockReleaseInsideLock = (
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) =>
  req.method === "POST" && isAdminOrderCancelPath(req.originalUrl ?? req.path)
    ? preReleaseCancelStock(req, res, next)
    : next()

export default defineMiddlewares({
  routes: [
    // Request id on every route (AG-015-10): header plus structured logs.
    {
      matcher: "/*",
      middlewares: [requestIdMiddleware as never],
    },
    // No supplier ids or internal ac_* metadata in any store response
    // (B125-02). Registered before every other store middleware, so error
    // bodies they write are filtered too.
    {
      matcher: "/store/*",
      middlewares: [storeResponseFilter],
    },
    // Every admin route, core ones included (B119-03, IR-W2-105): a deleted
    // user's token or session gets 403, and every write is audit-logged.
    {
      matcher: "/admin/*",
      middlewares: [adminWriteAudit as never, liveAdminUser as never],
    },
    // Readiness probe (AG-015-21): public, so rate limited per IP, fail open.
    {
      method: ["GET"],
      matcher: READY_PATH,
      middlewares: [readyRateLimit],
    },
    // Actor before validation on every custom admin route (AG-015-27): a
    // deleted user's token gets 403 before any scope, query or body check.
    {
      matcher: ADMIN_AC_PATH,
      middlewares: [liveAdminActor as never],
    },
    // Audit line for every admin mutation (B128-03), after the actor check.
    {
      method: [...AUDITED_METHODS],
      matcher: ADMIN_AC_PATH,
      middlewares: [adminMutationAudit as never],
    },
    // Catalogue import (catalogue-import.md section 2): admin-only (Medusa
    // authenticates every /admin route), larger JSON body for the 5 MB file.
    {
      method: ["POST"],
      matcher: IMPORT_PATH,
      bodyParser: { sizeLimit: BODY_LIMIT },
      middlewares: [catalogueImportRateLimit],
    },
    {
      method: ["GET"],
      matcher: `${IMPORT_PATH}/*`,
      middlewares: [catalogueImportRateLimit],
    },
    // Finance ledger and reconciliation API (commerce-operations.md 4.7):
    // admin-only, shared limiter.
    {
      method: ["GET", "POST"],
      matcher: `${FINANCE_PATH}/*`,
      middlewares: [financeAdminRateLimit],
    },
    // Exception queue API (commerce-operations.md 4.6): admin-only, shared limiter.
    {
      method: ["GET", "POST"],
      matcher: EXCEPTIONS_PATH,
      middlewares: [exceptionsAdminRateLimit],
    },
    {
      method: ["GET", "POST"],
      matcher: `${EXCEPTIONS_PATH}/*`,
      middlewares: [exceptionsAdminRateLimit],
    },
    // Runtime governance API (commerce-operations.md 2.1 and 6): admin-only,
    // shared limiter; decision routes check for a signed-in admin user.
    {
      method: ["GET", "POST"],
      matcher: `${GOVERNANCE_PATH}/*`,
      middlewares: [governanceAdminRateLimit],
    },
    // Support admin API (commerce-operations.md 5.1-5.4): admin-only, shared
    // limiter.
    {
      method: ["GET", "POST"],
      matcher: `${SUPPORT_PATH}/*`,
      middlewares: [supportAdminRateLimit],
    },
    // Supplier orders API (commerce-operations.md 4.4, 4.5): admin-only,
    // shared limiter.
    {
      method: ["GET", "POST"],
      matcher: SUPPLIER_ORDERS_PATH,
      middlewares: [supplierOrdersAdminRateLimit],
    },
    // Runtime commerce CEO API (commerce-operations.md 6.7, 6.8):
    // admin-only, shared limiter.
    {
      method: ["GET", "POST"],
      matcher: `${COMMERCE_CEO_PATH}/*`,
      middlewares: [commerceCeoAdminRateLimit],
    },
    {
      method: ["GET", "POST"],
      matcher: `${SUPPLIER_ORDERS_PATH}/*`,
      middlewares: [supplierOrdersAdminRateLimit],
    },
    // Marketing admin API (commerce-operations.md 8.3, AG-013-02): admin-only,
    // shared limiter; decision routes check for a signed-in admin user.
    {
      method: ["GET", "POST"],
      matcher: `${MARKETING_PATH}/*`,
      middlewares: [marketingAdminRateLimit],
    },
    // Post-purchase API: risk, returns, refunds (commerce-operations.md 4.8):
    // admin-only, shared limiter; every POST checks for a signed-in admin user.
    {
      method: ["GET", "POST"],
      matcher: `${POST_PURCHASE_PATH}/*`,
      middlewares: [postPurchaseAdminRateLimit],
    },
    // Order operations API (commerce-operations.md 4.1, 4.8, AG-009-04):
    // admin-only, shared limiter.
    {
      method: ["GET"],
      matcher: ORDER_OPS_PATH,
      middlewares: [orderOpsAdminRateLimit],
    },
    {
      method: ["GET", "POST"],
      matcher: `${ORDER_OPS_PATH}/*`,
      middlewares: [orderOpsAdminRateLimit],
    },
    // Invoices and credit notes (AG-009-10): admin-only, order-ops limiter.
    {
      method: ["GET"],
      matcher: "/admin/ac/invoices",
      middlewares: [orderOpsAdminRateLimit],
    },
    {
      method: ["POST"],
      matcher: "/admin/ac/invoices/reconcile",
      middlewares: [orderOpsAdminRateLimit],
    },
    {
      method: ["GET"],
      matcher: "/admin/ac/invoices/*",
      middlewares: [orderOpsAdminRateLimit],
    },
    // Pricing admin API (commerce-operations.md 7.3): admin-only, shared
    // limiter; decision routes check for a signed-in admin user.
    {
      method: ["GET", "POST"],
      matcher: `${PRICING_PATH}/*`,
      middlewares: [pricingAdminRateLimit],
    },
    // Store registry API (commerce-operations.md 9.2, AG-014-01): admin-only,
    // shared limiter. PROMPT-007 owns /admin/ac/stores (INT-W2-B).
    {
      method: ["GET", "POST"],
      matcher: STORE_REGISTRY_PATH,
      middlewares: [storeRegistryAdminRateLimit],
    },
    {
      method: ["GET", "POST"],
      matcher: `${STORE_REGISTRY_PATH}/*`,
      middlewares: [storeRegistryAdminRateLimit],
    },
    // Storefront config of the key's own store (AG-014-01): shared limiter.
    {
      method: ["GET"],
      matcher: STOREFRONT_CONFIG_PATH,
      middlewares: [storefrontConfigRateLimit],
    },
    // Supplier admin API (supplier-pipeline.md section 13): admin-only,
    // shared limiter; the sync route takes upload feeds up to 5 MB.
    {
      method: ["POST"],
      matcher: `${SUPPLIERS_PATH}/:id/sync`,
      bodyParser: { sizeLimit: SYNC_BODY_LIMIT },
    },
    {
      method: ["GET", "POST"],
      matcher: SUPPLIERS_PATH,
      middlewares: [supplierAdminRateLimit],
    },
    {
      method: ["GET", "POST"],
      matcher: `${SUPPLIERS_PATH}/*`,
      middlewares: [supplierAdminRateLimit],
    },
    // Lifecycle and approvals (product-lifecycle.md 5.1): admin-only, shared limiter.
    {
      method: ["GET"],
      matcher: `${LIFECYCLE_PATH}/*`,
      middlewares: [lifecycleAdminRateLimit],
    },
    {
      method: ["GET"],
      matcher: APPROVALS_PATH,
      middlewares: [lifecycleAdminRateLimit],
    },
    {
      method: ["POST"],
      matcher: `${APPROVALS_PATH}/*`,
      middlewares: [lifecycleAdminRateLimit],
    },
    // Product research API (product-lifecycle.md section 5.2): admin-only,
    // shared limiter.
    {
      method: ["GET", "POST"],
      matcher: `${RESEARCH_PATH}/*`,
      middlewares: [researchAdminRateLimit],
    },
    // Product validation API (product-lifecycle.md section 7.1): admin-only,
    // shared limiter.
    {
      method: ["GET", "POST"],
      matcher: `${VALIDATION_PATH}/*`,
      middlewares: [validationAdminRateLimit],
    },
    // Stores and launch admin API (product-lifecycle.md section 7.2):
    // admin-only, shared limiters; store price bodies stay small.
    {
      method: ["GET", "POST"],
      matcher: STORES_PATH,
      middlewares: [storesAdminRateLimit],
    },
    {
      method: ["GET", "POST"],
      matcher: `${STORES_PATH}/*`,
      bodyParser: { sizeLimit: "256kb" },
      middlewares: [storesAdminRateLimit],
    },
    {
      method: ["GET", "POST"],
      matcher: `${LAUNCH_PATH}/*`,
      middlewares: [launchAdminRateLimit],
    },
    // Active alerts for the control-centre banner (AG-015-21): admin-only read.
    {
      method: ["GET"],
      matcher: ALERTS_PATH,
      middlewares: [monitoringAdminRateLimit],
    },
    // Owner overview (AG-015-41): read only, own limiter.
    {
      method: ["GET"],
      matcher: OVERVIEW_PATH,
      middlewares: [overviewRateLimit],
    },
    // Store monitoring report (product-lifecycle.md section 7.2): admin-only,
    // read-only, one validation read per link and store, so limited.
    {
      method: ["GET"],
      matcher: MONITORING_PATH,
      middlewares: [monitoringAdminRateLimit],
    },
    {
      // Measurement reads, entries and reports (product-lifecycle.md 8.1)
      method: ["GET", "POST"],
      matcher: `${MEASUREMENT_PATH}/*`,
      middlewares: [measurementAdminRateLimit],
    },
    // Mail provider bounce and complaint events (B115-01): the route checks
    // the signature over the raw body.
    {
      method: ["POST"],
      matcher: EMAIL_EVENTS_PATH,
      bodyParser: { preserveRawBody: true },
      // B132-08 (IR-W2-102 L3): per-IP limit before the HMAC work.
      middlewares: [emailEventsRateLimit],
    },
    // Stripe webhook body parser (B115-05): raw bytes for the signature and
    // an explicit 1 MB limit. A STATIC entry, so it wins Medusa's body-parser
    // lookup over core's own "/hooks/payment/:provider" entry (IR-W2-113 M2).
    // No middlewares here: the guard runs once, from the entry below.
    {
      method: ["POST"],
      matcher: STRIPE_WEBHOOK_PATH,
      bodyParser: {
        preserveRawBody: true,
        sizeLimit: STRIPE_WEBHOOK_BODY_LIMIT,
      },
    },
    // Stripe webhook guard on every URL Medusa resolves to our provider
    // (B123-05): non-canonical spellings get 404, the canonical path gets the
    // signature pre-check and event de-duplication. Core already preserves
    // the raw body on this matcher.
    {
      method: ["POST"],
      matcher: PAYMENT_WEBHOOK_MATCHER,
      middlewares: [stripeWebhookRouteGuard],
    },
    // Product pages show the price of the key's store (product-lifecycle.md
    // 7.2). Medusa's own matchers, so these run after its setPricingContext.
    ...STORE_PRICED_ROUTES.map((matcher) => ({
      method: ["GET" as const],
      matcher,
      middlewares: [capCatalogueLimit, addStoreToPricingContext],
    })),
    // IR-W2-210 M1b: price and stock writes outside the order money lock
    // (registered before the product and price guards so a key gets 403 first)
    // refuse unscoped API keys too (same allow-list as above). A separate
    // entry list: none of these paths takes the order money lock.
    ...[
      "/admin/draft-orders",
      "/admin/draft-orders/*",
      "/admin/price-lists",
      "/admin/price-lists/*",
      "/admin/products",
      "/admin/products/*",
      "/admin/promotions",
      "/admin/promotions/*",
      "/admin/inventory-items",
      "/admin/inventory-items/*",
      "/admin/reservations",
      "/admin/reservations/*",
      "/admin/stock-locations",
      "/admin/stock-locations/*",
    ].map((matcher) => ({
      method: ["POST" as const, "DELETE" as const],
      matcher,
      middlewares: [
        authenticate("user", ["session", "bearer", "api-key"]),
        refuseApiKeyMoneyWrite,
      ],
    })),
    // IR-W2-210 M1a: identity writes never accept an API key.
    ...[
      "/admin/invites",
      "/admin/invites/*",
      "/admin/users",
      "/admin/users/*",
      "/admin/api-keys",
      "/admin/api-keys/*",
    ].map((matcher) => ({
      method: ["POST" as const, "DELETE" as const],
      matcher,
      middlewares: [
        // allowUnregistered: the invite accept call carries a not-yet-user token.
        authenticate("user", ["session", "bearer", "api-key"], {
          allowUnregistered: true,
        }),
        refuseApiKeyIdentityWrite,
      ],
    })),
    // IR-W2-268 M1: minting a secret key (an agent identity) needs the
    // password again, so a session alone cannot launder its own approvals.
    {
      method: ["POST"],
      matcher: "/admin/api-keys",
      middlewares: [refuseCoreSecretApiKeyCreate],
    },
    // IR-W2-270 M1: an invite (token returned) mints a second admin, so
    // issuing one needs the password again via /admin/ac/invites.
    ...["/admin/invites", "/admin/invites/:id/resend"].map((matcher) => ({
      method: ["POST" as const],
      matcher,
      middlewares: [refuseCoreInviteIssue],
    })),
    // IR-W2-271 H1: a reset token in the response would let a session set a
    // new password and pass every step-up; refused for everyone.
    {
      method: ["POST"],
      matcher: "/admin/users/:id/reset-password",
      middlewares: [refuseCoreAdminPasswordReset],
    },
    // Store prices are written only through the store_launch service.
    ...["/admin/price-lists", "/admin/price-lists/*"].map((matcher) => ({
      method: ["POST" as const, "DELETE" as const],
      matcher,
      middlewares: [rejectAdminPriceListWrites],
    })),
    // Products enter, leave or change in a store's channel only through
    // store publication (AG-007-12, review S-01/S-04). Users and API keys.
    {
      method: ["POST"],
      matcher: "/admin/products",
      middlewares: [guardProductCreate],
    },
    {
      method: ["POST", "DELETE"],
      matcher: "/admin/products/:id",
      middlewares: [guardProductUpdate],
    },
    {
      method: ["POST"],
      matcher: "/admin/products/batch",
      middlewares: [guardProductBatch],
    },
    ...[
      "/admin/products/:id/variants",
      "/admin/products/:id/variants/batch",
    ].map((matcher) => ({
      method: ["POST" as const],
      matcher,
      middlewares: [guardVariantCreate],
    })),
    {
      method: ["POST"],
      matcher: "/admin/sales-channels/:id/products",
      middlewares: [guardChannelProducts],
    },
    {
      method: ["POST"],
      matcher: "/admin/api-keys/:id/sales-channels",
      middlewares: [guardKeyChannels],
    },
    ...[
      "/admin/products/import",
      "/admin/products/import/*",
      "/admin/products/imports",
      "/admin/products/imports/*",
    ].map((matcher) => ({
      method: ["POST" as const],
      matcher,
      middlewares: [rejectMedusaProductImport],
    })),
    // AG-015-12: one money or stock action per order at a time
    // (guards/order-money-lock.ts). Authenticated here as well, so no
    // anonymous call can hold an order's lock. Each path must match exactly
    // one of these entries: two would take the same lock twice and wait.
    // F-01 (paid cancel refusal) must run INSIDE the lock, so its paid check
    // sees any webhook capture that finished first (IR-W2-51 F4): pass it to
    // orderMoneyLock("order", [check]) on "/admin/orders/:id/*" (the check
    // tests req.path for /cancel itself), never as a separate entry.
    // Fulfilment-module routes are locked too (AG-015-12b, IR-W2-51 R1).
    ...(
      [
        ["/admin/orders/:id", "order"],
        ["/admin/orders/:id/*", "order"],
        ["/admin/order-edits", "body_order"],
        ["/admin/order-edits/:id", "order"],
        ["/admin/order-edits/:id/*", "order"],
        ["/admin/claims", "body_order"],
        ["/admin/claims/:id", "claim"],
        ["/admin/claims/:id/*", "claim"],
        ["/admin/exchanges", "body_order"],
        ["/admin/exchanges/:id", "exchange"],
        ["/admin/exchanges/:id/*", "exchange"],
        ["/admin/returns", "body_order"],
        ["/admin/returns/:id", "return"],
        ["/admin/returns/:id/*", "return"],
        ["/admin/payments/:id/*", "payment"],
        ["/admin/payment-collections", "body_order"],
        ["/admin/payment-collections/:id", "payment_collection"],
        ["/admin/payment-collections/:id/*", "payment_collection"],
        ["/admin/fulfillments", "body_order"],
        ["/admin/fulfillments/:id/*", "fulfillment"],
      ] as const
    ).map(([matcher, target]) => ({
      method: ["POST" as const, "DELETE" as const],
      matcher,
      middlewares: [
        authenticate("user", ["session", "bearer", "api-key"]),
        // B168-04: unscoped secret API keys never move money or stock.
        refuseApiKeyMoneyWrite,
        // A paid order is never cancelled with its capture unrefunded: 409
        // refund_required and a cancellation_conflict exception (AG-015-F01,
        // commerce-operations.md 4.8 and 12), checked inside the lock.
        matcher === "/admin/orders/:id/*"
          ? orderMoneyLock(target, [
              paidCancelInsideLock,
              stockReleaseInsideLock,
            ])
          : matcher === "/admin/payments/:id/*"
            ? // IR-W2-131: no refund while a shipment_after_cancel exception is open.
              orderMoneyLock(target, [refuseHeldPaymentRefund])
            : orderMoneyLock(target),
      ],
    })),
    // Running or completing workflows by hand would bypass every guard above.
    {
      method: ["POST"],
      matcher: "/admin/workflows-executions/*",
      middlewares: [rejectManualWorkflowRuns],
    },
    ...["/admin/price-preferences", "/admin/price-preferences/*"].map(
      (matcher) => ({
        method: ["POST" as const, "DELETE" as const],
        matcher,
        middlewares: [rejectPricePreferenceWrites],
      })
    ),
    // Guests never read orders through the built-in route.
    {
      method: ["GET"],
      matcher: "/store/orders/:id",
      middlewares: [
        authenticate("customer", ["session", "bearer"]),
        requireOwnOrder,
      ],
    },
    // Public abuse limits (AG-015-38): bounded store pages, cart and
    // promotion write limits per client IP, a line cap per cart, and login,
    // register and reset limits per IP, and failed attempts per account. All fail
    // closed. Registered before the cart guards, so a refused call costs no
    // database read.
    {
      method: ["GET"],
      matcher: "/store/*",
      middlewares: [capStorePagination],
    },
    // Catalogue read cache (AG-015-46): anonymous product reads per store
    // channel, key and locale, at most 30 s; after the pagination cap, so a
    // refused page is never stored.
    ...STORE_READ_CACHE_PATHS.map((matcher) => ({
      method: ["GET" as const],
      matcher,
      middlewares: [storeReadCacheMiddleware],
    })),
    {
      method: ["POST"],
      matcher: "/store/carts",
      middlewares: [storeCartCreateRateLimit, validateCartCreateItems],
    },
    ...["/store/carts/:id", "/store/carts/:id/*"].map((matcher) => ({
      method: ["POST" as const, "DELETE" as const],
      matcher,
      middlewares: [storeCartWriteRateLimit],
    })),
    {
      method: ["POST", "DELETE"],
      matcher: "/store/carts/:id/promotions",
      middlewares: [storePromotionRateLimit],
    },
    {
      method: ["POST"],
      matcher: "/store/carts/:id/line-items",
      middlewares: [capCartLines],
    },
    // Guest checkout only (D-016, B182-01): customer accounts answer 404
    // before the auth limits and any database read.
    ...CUSTOMER_ACCOUNT_PATHS.map((matcher) => ({
      matcher,
      middlewares: [refuseCustomerAccounts],
    })),
    ...[
      "/auth/:actor_type/:auth_provider",
      "/auth/:actor_type/:auth_provider/register",
      "/auth/:actor_type/:auth_provider/reset-password",
    ].map((matcher) => ({
      method: ["POST" as const],
      matcher,
      middlewares: [authIpRateLimit, authFailureLimit],
    })),
    // Password policy where a password is set (B138-01).
    ...[
      "/auth/:actor_type/:auth_provider/register",
      "/auth/:actor_type/:auth_provider/update",
    ].map((matcher) => ({
      method: ["POST" as const],
      matcher,
      middlewares: [passwordPolicy as never],
    })),
    // No metadata in any store cart or line-item body.
    {
      method: ["POST"],
      matcher: "/store/carts",
      middlewares: [rejectMetadata],
    },
    {
      method: ["POST", "DELETE"],
      matcher: "/store/carts/:id",
      middlewares: [rejectMetadata],
    },
    // A cart is created in the key's own store and stays there
    // (product-lifecycle.md 7.2).
    {
      method: ["POST"],
      matcher: "/store/carts",
      middlewares: [cartCreateRateLimit, requireKeyChannelOnCartCreate],
    },
    {
      method: ["POST"],
      matcher: "/store/carts/:id",
      middlewares: [rejectSalesChannelChange],
    },
    // Only a product published in the cart's store can be added.
    {
      method: ["POST"],
      matcher: "/store/carts",
      middlewares: [requireVariantInCartChannel],
    },
    {
      method: ["POST"],
      matcher: "/store/carts/:id/line-items",
      middlewares: [requireVariantInCartChannel],
    },
    // A quantity raise needs the product still published in the cart's store.
    {
      method: ["POST"],
      matcher: "/store/carts/:id/line-items/:line_id",
      middlewares: [requireLineProductAvailableOnRaise],
    },
    {
      method: ["POST"],
      matcher: "/store/carts",
      middlewares: [guestCustomerLock],
    },
    {
      method: ["POST", "DELETE"],
      matcher: "/store/carts/:id/*",
      middlewares: [rejectMetadata],
    },
    // A completed cart is gone for store clients (it holds guest PII).
    {
      method: ["GET", "POST", "DELETE"],
      matcher: "/store/carts/:id",
      middlewares: [hideCompletedCart],
    },
    {
      method: ["GET", "POST", "DELETE"],
      matcher: "/store/carts/:id/*",
      middlewares: [hideCompletedCart],
    },
    // Promotions are blocked on store carts (owner decision 2026-12-12)
    // before Medusa applies them (AG-007-20b).
    {
      method: ["POST"],
      matcher: "/store/carts/:id/promotions",
      middlewares: [refuseStoreCartPromotion],
    },
    // Line quantity 1 to 10.
    {
      method: ["POST"],
      matcher: "/store/carts/:id/line-items",
      middlewares: [validateLineQuantity],
    },
    {
      method: ["POST"],
      matcher: "/store/carts/:id/line-items/:line_id",
      middlewares: [validateLineQuantity],
    },
    // Only the Stripe webhook completes carts (AG6-02).
    {
      method: ["POST"],
      matcher: "/store/carts/:id/complete",
      middlewares: [blockStorePaymentCreation],
    },
    // No cart edit while its Checkout Session can still be paid or is paid:
    // an open session is expired first, a paid or processing one answers 409
    // payment_pending (B114-08, B126-05).
    ...["/store/carts/:id", "/store/carts/:id/*"].map((matcher) => ({
      method: ["POST" as const, "DELETE" as const],
      matcher,
      middlewares: [refuseCartEditWhilePaying],
    })),
    // Parallel first use of one guest e-mail would make Medusa answer 400
    // "customer already exists" (AG-007-21). Registered after the payment
    // guard, so its Stripe calls never run under this lock (IR-W2-114 L2).
    {
      method: ["POST"],
      matcher: "/store/carts/:id",
      middlewares: [guestCustomerLock],
    },
    // Only the checkout start route creates payment collections and sessions.
    {
      method: ["POST"],
      matcher: "/store/payment-collections",
      middlewares: [blockStorePaymentCreation],
    },
    {
      method: ["POST"],
      matcher: "/store/payment-collections/:id/payment-sessions",
      middlewares: [blockStorePaymentCreation],
    },
    // Privacy requests API (AG-010-02): admin-only, shared limiter; decision
    // routes check for a signed-in admin user.
    {
      method: ["GET", "POST"],
      matcher: PRIVACY_REQUESTS_PATH,
      middlewares: [privacyAdminRateLimit],
    },
    {
      method: ["GET", "POST"],
      matcher: `${PRIVACY_REQUESTS_PATH}/*`,
      middlewares: [privacyAdminRateLimit],
    },
    // Storefront contact form (AG-010-02): small JSON body; the route counts
    // per IP and per address hash itself.
    {
      method: ["POST"],
      matcher: SUPPORT_CONTACT_PATH,
      bodyParser: { sizeLimit: CONTACT_BODY_LIMIT },
    },
    // Customer self-service (AG-016-01, contract 15): small JSON bodies; the
    // routes count per IP, per order and per address themselves.
    ...SELF_SERVICE_PATHS.map((matcher) => ({
      method: ["POST" as const],
      matcher,
      bodyParser: { sizeLimit: SELF_SERVICE_BODY_LIMIT },
    })),
  ],
})
