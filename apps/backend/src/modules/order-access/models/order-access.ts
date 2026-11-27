import { model } from "@medusajs/framework/utils"

/**
 * Guest order access (first-shopping-journey.md sections 5 and 7).
 * Not exposed through any store API; only the checkout start and order status
 * routes use it. Holds no personal data.
 */
const OrderAccess = model
  .define("order_access", {
    id: model.id({ prefix: "oacc" }).primaryKey(),
    cart_id: model.text(),
    /** Opaque reference used in URLs (16 random bytes, base64url). */
    order_ref: model.text(),
    /** SHA-256 (hex) of the current 32-byte access token. */
    token_hash: model.text(),
    /**
     * SHA-256 (hex) of the validated cart at checkout start (AG6-03,
     * checkout-hardening.md section 1). Holds no readable personal data.
     */
    binding_hash: model.text().nullable(),
    /** Medusa payment session the binding belongs to. */
    bound_session_id: model.text().nullable(),
    /** `binding_mismatch` or `unreconciled` once a person must look (else null). */
    attention_reason: model.text().nullable(),
  })
  .indexes([
    { on: ["cart_id"], unique: true, where: "deleted_at IS NULL" },
    { on: ["order_ref"], unique: true, where: "deleted_at IS NULL" },
  ])

export default OrderAccess
