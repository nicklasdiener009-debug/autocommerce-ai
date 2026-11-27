import { authenticate, defineMiddlewares } from "@medusajs/framework/http"
import {
  blockStorePaymentCreation,
  hideCompletedCart,
  rejectMetadata,
  requireOwnOrder,
  validateLineQuantity,
} from "./guards/store-hardening"
import {
  STRIPE_WEBHOOK_PATH,
  stripeWebhookGuard,
} from "./guards/stripe-webhook"
import {
  BODY_LIMIT,
  IMPORT_PATH,
  catalogueImportRateLimit,
} from "./admin/ac/catalogue-import/shared"

/**
 * Custom middlewares (first-shopping-journey.md section 9). The functions live
 * in ./guards; this file is the single place that wires them to routes.
 */
export default defineMiddlewares({
  routes: [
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
    // Stripe webhook: signature pre-check and event de-duplication.
    {
      method: ["POST"],
      matcher: STRIPE_WEBHOOK_PATH,
      bodyParser: { preserveRawBody: true },
      middlewares: [stripeWebhookGuard],
    },
    // Guests never read orders through the built-in route.
    {
      method: ["GET"],
      matcher: "/store/orders/:id",
      middlewares: [
        authenticate("customer", ["session", "bearer"]),
        requireOwnOrder,
      ],
    },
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
  ],
})
