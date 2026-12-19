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
import {
  REDACTED_BODY,
  REPLAY_CLAIM_STALE_MS,
} from "../stripe-checkout/dead-letter"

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
        // A replay marked it superseded while a Stripe delivery held the
        // claim, and that delivery then failed: the event is open again.
        await this.reopenSupersededDeadLetter(row.id, row.reason)
        return false
      }
      throw e
    }
  }

  @InjectManager()
  async reopenSupersededDeadLetter(
    id: string,
    reason: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    const knex = (sharedContext.manager as any).getKnex()
    const n = await knex("stripe_dead_letter")
      .where({ id, status: "superseded" })
      .whereNull("deleted_at")
      .whereNot({ raw_body: REDACTED_BODY })
      .update({ status: "pending", reason, updated_at: knex.fn.now() })
    return Number(n) > 0
  }

  /**
   * A later delivery of the same event id was processed (2xx after the
   * claim): its `processing_failed` letter must never be replayed (B170-01).
   * Only pending letters of that reason change; letters stored for a 200
   * answer (orphaned, mismatch) keep waiting for an admin.
   */
  @InjectManager()
  async supersedeDeadLetter(
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    const knex = (sharedContext.manager as any).getKnex()
    const n = await knex("stripe_dead_letter")
      .where({ id, status: "pending", reason: "processing_failed" })
      .whereNull("deleted_at")
      .update({ status: "superseded", updated_at: knex.fn.now() })
    return Number(n) > 0
  }

  /**
   * Atomic pending -> replaying claim (B170-01): one caller gets a token, so
   * two admin clicks cannot both emit. A `replaying` claim older than
   * REPLAY_CLAIM_STALE_MS (a crashed replay) can be taken again; the new
   * token makes every later write of the crashed replay a no-op (IR-206).
   * null when the letter could not be taken.
   */
  @InjectManager()
  async claimDeadLetterForReplay(
    id: string,
    now: Date = new Date(),
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string | null> {
    const knex = (sharedContext.manager as any).getKnex()
    const stale = new Date(now.getTime() - REPLAY_CLAIM_STALE_MS)
    const token = randomBytes(12).toString("base64url")
    const n = await knex("stripe_dead_letter")
      .where({ id })
      .whereNull("deleted_at")
      .whereNot({ raw_body: REDACTED_BODY })
      .where((q: any) =>
        q
          .where({ status: "pending" })
          .orWhere((q2: any) =>
            q2.where({ status: "replaying" }).where("updated_at", "<", stale)
          )
      )
      .update({ status: "replaying", replay_token: token, updated_at: now })
    return Number(n) > 0 ? token : null
  }

  /**
   * Claims the Stripe event id for the replay holding `token` (IR-206 M1),
   * in one transaction with marking the letter, so a crash cannot leave a
   * claim without its owner recorded:
   * - `claimed`: the claim was free and is now the replay's;
   * - `owned`: an earlier replay of this letter claimed it and died before
   *   finishing (the letter still says so): nothing was processed, go on;
   * - `taken`: a Stripe delivery holds it (processed or in flight);
   * - `lost`: the letter claim is no longer this replay's.
   */
  @InjectManager()
  async claimStripeEventForReplay(
    id: string,
    eventType: string,
    token: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<"claimed" | "owned" | "taken" | "lost"> {
    const knex = (sharedContext.manager as any).getKnex()
    return knex.transaction(async (trx: any) => {
      const row = await trx("stripe_dead_letter")
        .where({ id, status: "replaying", replay_token: token })
        .whereNull("deleted_at")
        .forUpdate()
        .first("event_claimed_by_replay")
      if (!row) return "lost"
      const inserted = await trx("processed_stripe_event")
        .insert({ id, event_type: eventType })
        .onConflict("id")
        .ignore()
        .returning("id")
      if (inserted.length) {
        await trx("stripe_dead_letter")
          .where({ id })
          .update({ event_claimed_by_replay: true })
        return "claimed"
      }
      return row.event_claimed_by_replay ? "owned" : "taken"
    })
  }

  /**
   * Gives back the event claim of the replay holding `token` after it failed
   * (IR-206): a no-op for a replay whose letter claim was retaken.
   */
  @InjectManager()
  async releaseStripeEventForReplay(
    id: string,
    token: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    const knex = (sharedContext.manager as any).getKnex()
    return knex.transaction(async (trx: any) => {
      const n = await trx("stripe_dead_letter")
        .where({
          id,
          status: "replaying",
          replay_token: token,
          event_claimed_by_replay: true,
        })
        .whereNull("deleted_at")
        .update({ event_claimed_by_replay: false })
      if (!Number(n)) return false
      await trx("processed_stripe_event").where({ id }).del()
      return true
    })
  }

  /**
   * Ends a replay claim. Changes nothing unless the letter is `replaying`
   * under this replay's token.
   */
  @InjectManager()
  async finishDeadLetterReplay(
    id: string,
    token: string,
    outcome: {
      status: "pending" | "replayed" | "superseded"
      attempts: number
      last_error: string | null
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<boolean> {
    const knex = (sharedContext.manager as any).getKnex()
    const n = await knex("stripe_dead_letter")
      .where({ id, status: "replaying", replay_token: token })
      .whereNull("deleted_at")
      .update({
        ...outcome,
        replay_token: null,
        // event_claimed_by_replay is cleared only with the claim itself
        // (releaseStripeEventForReplay): if that release failed, the next
        // replay still recognises the claim as the letter's own
        updated_at: knex.fn.now(),
      })
    return Number(n) > 0
  }

  /** True when the Stripe event id is claimed (processed or in flight). */
  async isStripeEventClaimed(id: string): Promise<boolean> {
    const rows = await this.listProcessedStripeEvents(
      { id },
      { take: 1, select: ["id"] }
    )
    return rows.length > 0
  }

  /**
   * Retention (B170-01, L6, docs/operations/data-retention.md): the stored
   * body can hold customer e-mail and addresses. Closed letters (replayed,
   * superseded) last updated before `closedBefore` and open ones (pending)
   * before `openBefore` get the body replaced by REDACTED_BODY; pending ones
   * become `expired` (no longer replayable). The row (Stripe ids, type,
   * reason, status) stays as the trace. Idempotent; batches of 500.
   */
  @InjectManager()
  async redactExpiredDeadLetters(
    closedBefore: Date,
    openBefore: Date,
    opts: { dry?: boolean } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ redacted: number }> {
    const knex = (sharedContext.manager as any).getKnex()
    const due = (q: any) =>
      q
        .whereNull("deleted_at")
        .whereNot({ raw_body: REDACTED_BODY })
        .where((w: any) =>
          w
            .where((a: any) =>
              a
                .whereIn("status", ["replayed", "superseded"])
                .where("updated_at", "<", closedBefore)
            )
            .orWhere((b: any) =>
              b
                .where({ status: "pending" })
                .where("updated_at", "<", openBefore)
            )
        )
    if (opts.dry) {
      const [{ n }] = await due(knex("stripe_dead_letter")).count({ n: "*" })
      return { redacted: Number(n) }
    }
    let redacted = 0
    for (let i = 0; i < 200; i++) {
      const ids: string[] = (
        await due(knex("stripe_dead_letter")).select("id").limit(500)
      ).map((r: { id: string }) => r.id)
      if (!ids.length) break
      const n = await due(knex("stripe_dead_letter"))
        .whereIn("id", ids)
        .update({
          raw_body: REDACTED_BODY,
          status: knex.raw(
            "case when status = 'pending' then 'expired' else status end"
          ),
        })
      redacted += Number(n)
      if (ids.length < 500) break
    }
    return { redacted }
  }

  /** True when a pending capture event is stored for this payment ref. */
  async hasPendingCapture(relatedRef: string | null): Promise<boolean> {
    if (!relatedRef) return false
    const rows = await this.listStripeDeadLetters(
      { related_ref: relatedRef, status: ["pending", "replaying"] },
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
