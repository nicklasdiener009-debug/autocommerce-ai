import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils"
import { isLinkToken, verifyOrderLink } from "../../lib/order-link"
import OrderAccess from "./models/order-access"
import ProcessedStripeEvent from "./models/processed-stripe-event"
import StripeDeadLetter from "./models/stripe-dead-letter"

export function newOrderRef(): string {
  return randomBytes(16).toString("base64url")
}

export function newAccessToken(): string {
  return randomBytes(32).toString("base64url")
}

export function hashAccessToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex")
}

/** Constant-time comparison of a presented token against the stored hash. */
export function tokenMatches(token: unknown, storedHash: unknown): boolean {
  if (typeof token !== "string" || typeof storedHash !== "string") {
    return false
  }
  if (!/^[0-9a-f]{64}$/.test(storedHash)) {
    return false
  }
  // Hash first, so the comparison length never depends on the input.
  const a = Buffer.from(hashAccessToken(token), "hex")
  const b = Buffer.from(storedHash, "hex")
  return timingSafeEqual(a, b)
}

/** Why a captured payment needs a person (checkout-hardening.md 1.4, 1.6). */
export type AttentionReason = "binding_mismatch" | "unreconciled"

export const ORDER_REF_PATTERN = /^[A-Za-z0-9_-]{22}$/

class OrderAccessModuleService extends MedusaService({
  OrderAccess,
  ProcessedStripeEvent,
  StripeDeadLetter,
}) {
  /**
   * Returns the cart's record (creating it on first use) with a freshly
   * rotated token. Only the hash is stored; the token is returned once.
   */
  async issueAccess(
    cartId: string
  ): Promise<{ order_ref: string; access_token: string }> {
    const { order_ref } = await this.ensureOrderRef(cartId)
    return { order_ref, access_token: await this.rotateToken(cartId) }
  }

  /**
   * Returns the cart's order_ref, creating the record on first use. A new
   * record gets the hash of a random token that is discarded, so no token is
   * valid until rotateToken runs (security review B-03).
   */
  async ensureOrderRef(cartId: string): Promise<{ order_ref: string }> {
    const [existing] = await this.listOrderAccesses({ cart_id: cartId })
    if (existing) {
      return { order_ref: existing.order_ref }
    }
    const created = await this.createOrderAccesses({
      cart_id: cartId,
      order_ref: newOrderRef(),
      token_hash: hashAccessToken(newAccessToken()),
    })
    return { order_ref: created.order_ref }
  }

  /** Stores the hash of a fresh token and returns the token (once). */
  async rotateToken(cartId: string): Promise<string> {
    const [existing] = await this.listOrderAccesses({ cart_id: cartId })
    if (!existing) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        "No order access record"
      )
    }
    const token = newAccessToken()
    await this.updateOrderAccesses({
      id: existing.id,
      token_hash: hashAccessToken(token),
    })
    return token
  }

  /** Resolves an order_ref + token to its cart ID, or null (no oracle). */
  async resolveAccess(
    orderRef: unknown,
    token: unknown
  ): Promise<string | null> {
    if (typeof orderRef !== "string" || !ORDER_REF_PATTERN.test(orderRef)) {
      // still hash once so timing does not reveal the format check
      tokenMatches(typeof token === "string" ? token : "", "0".repeat(64))
      return null
    }
    const [record] = await this.listOrderAccesses({ order_ref: orderRef })
    if (isLinkToken(token)) {
      // Signed link from the order e-mails (AG-016-05): no stored token.
      return record && verifyOrderLink(orderRef, token, Date.now() / 1000)
        ? record.cart_id
        : null
    }
    const ok = tokenMatches(token, record?.token_hash ?? "0".repeat(64))
    return record && ok ? record.cart_id : null
  }

  async findByCart(cartId: string) {
    const [record] = await this.listOrderAccesses({ cart_id: cartId })
    return record ?? null
  }

  /**
   * Stores the validated-cart binding for the payment session that start
   * created or reused (AG6-03).
   */
  async setBinding(
    cartId: string,
    sessionId: string,
    bindingHash: string
  ): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(bindingHash)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid binding")
    }
    const [existing] = await this.listOrderAccesses({ cart_id: cartId })
    if (!existing) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        "No order access record"
      )
    }
    await this.updateOrderAccesses({
      id: existing.id,
      binding_hash: bindingHash,
      bound_session_id: sessionId,
    })
  }

  /**
   * Sets attention_reason only if it is still empty, in one conditional
   * UPDATE. true for exactly one caller per cart, so the
   * `ac.payment.unreconciled` event is emitted once (section 1.6).
   */
  @InjectManager()
  async markAttention(
    cartId: string,
    reason: AttentionReason,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    const knex = (sharedContext.manager as any).getKnex()
    const changed = await knex("order_access")
      .where({ cart_id: cartId })
      .whereNull("deleted_at")
      .whereNull("attention_reason")
      .update({ attention_reason: reason, updated_at: knex.fn.now() })
    return Number(changed) > 0
  }

  /**
   * Claims a Stripe event ID. true on the first delivery; false when the ID
   * was already claimed (duplicate or concurrent delivery).
   */
  async claimStripeEvent(eventId: string, eventType: string): Promise<boolean> {
    try {
      await this.createProcessedStripeEvents({
        id: eventId,
        event_type: eventType,
      })
      return true
    } catch (e) {
      const msg = String((e as Error)?.message ?? "")
      const code = (e as { code?: string })?.code
      if (
        code === "23505" ||
        /already exists|duplicate key|unique/i.test(msg)
      ) {
        return false
      }
      throw e
    }
  }

  /**
   * Keeps a verified event for replay (B167-03). Idempotent by event id:
   * false when it is already stored.
   */
  async storeDeadLetter(row: {
    id: string
    event_type: string
    reason: string
    related_ref: string | null
    raw_body: string
  }): Promise<boolean> {
    try {
      await this.createStripeDeadLetters({ ...row, status: "pending" })
      return true
    } catch (e) {
      const msg = String((e as Error)?.message ?? "")
      const code = (e as { code?: string })?.code
      if (
        code === "23505" ||
        /already exists|duplicate key|unique/i.test(msg)
      ) {
        return false
      }
      throw e
    }
  }

  /** True when a pending capture event is stored for this payment ref. */
  async hasPendingCapture(relatedRef: string | null): Promise<boolean> {
    if (!relatedRef) return false
    const rows = await this.listStripeDeadLetters(
      { related_ref: relatedRef, status: "pending" },
      { take: 50, select: ["id", "event_type"] }
    )
    return rows.some((r: { event_type: string }) =>
      [
        "checkout.session.completed",
        "checkout.session.async_payment_succeeded",
      ].includes(r.event_type)
    )
  }

  /** Releases a claim so that Stripe's retry is processed (downstream failed). */
  async releaseStripeEvent(eventId: string): Promise<void> {
    await this.deleteProcessedStripeEvents(eventId)
  }
}

export default OrderAccessModuleService
