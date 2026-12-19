import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import Stripe from "stripe"
import { applyTestEnv, TEST_ENV, waitFor, WEBHOOK_PATH } from "../helpers"
import { createPaidOrder } from "./helpers/paid-order"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import { REDACTED_BODY } from "../../src/modules/stripe-checkout/dead-letter"
import { runRetention } from "../../src/jobs/data-retention"
import { DAY_MS } from "../../src/lib/retention/policy"
import { replayDeadLetter } from "../../src/lib/webhook-replay"

/**
 * B170-01 (IR-200 M1, L6; folds in B169-07): the Stripe webhook dead letter
 * and its admin replay on a real database. A dispute event whose ledger
 * booking fails is answered 500 and stored as `processing_failed`; the ledger
 * is then healed. Covers: Stripe's own retry succeeds -> the letter is
 * superseded and a replay is a no-op; two concurrent replays process once; a
 * failing replay releases the event claim and leaves the letter pending; a
 * superseded capture letter no longer blocks a later refund/dispute replay
 * (out_of_order); the retention sweep redacts old bodies at the boundary;
 * auth and unknown ids. Events are signed locally (FIXTURE: proves our code,
 * not Stripe's).
 */

applyTestEnv()
process.env.EXCEPTIONS_ADMIN_RATE_LIMIT = "10000"
jest.setTimeout(240 * 1000)

const STORE = "sc_dead_letter_store"
const BASE = "/admin/ac/webhook-dead-letters"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let realLedger: any
    let failing = false
    // B170-01 IR-206: a booking that waits here, like a replay whose process died
    let hang: Promise<void> | null = null
    let chargebackBookings = 0
    let seq = 0
    const ok = { validateStatus: () => true }
    const oa = () => container.resolve(ORDER_ACCESS_MODULE) as any
    const pg = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

    beforeAll(async () => {
      container = getContainer()
      realLedger = container.resolve(FINANCE_LEDGER_MODULE)
      // The real ledger, with a switch that makes booking fail like a
      // database outage, and a count of chargeback bookings that ran.
      const ledger = new Proxy(realLedger, {
        get(target, prop) {
          if (prop === "record") {
            return async (e: { kind: string }) => {
              if (hang) {
                await hang
                throw Object.assign(new Error("process died"), {
                  code: "crashed",
                })
              }
              if (failing)
                throw Object.assign(new Error("ledger down"), {
                  code: "ledger_down",
                })
              const r = await target.record(e)
              if (e.kind === "chargeback" && r.created) chargebackBookings++
              return r
            }
          }
          const v = target[prop]
          return typeof v === "function" ? v.bind(target) : v
        },
      })
      container.register(FINANCE_LEDGER_MODULE, asValue(ledger))
    })

    afterAll(() => {
      container.register(FINANCE_LEDGER_MODULE, asValue(realLedger))
    })

    beforeEach(async () => {
      failing = false
      hang = null
      chargebackBookings = 0
      const users = container.resolve(Modules.USER)
      const [user] = await users.listUsers({
        email: "dead-letter@example.test",
      })
      const u =
        user ?? (await users.createUsers({ email: "dead-letter@example.test" }))
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: u.id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: u.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
    })

    const replay = (id: string) =>
      api.post(`${BASE}/${id}/replay`, {}, { ...ok, ...admin })

    const disputeEvent = (pi: string) => {
      const n = `${Date.now()}_${++seq}`
      const payload = JSON.stringify({
        id: `evt_test_dl_${n}`,
        object: "event",
        type: "charge.dispute.created",
        livemode: false,
        api_version: "2026-11-18.endive",
        created: Math.floor(Date.now() / 1000),
        data: {
          object: {
            id: `dp_test_dl_${n}`,
            object: "dispute",
            amount: 5000,
            currency: "eur",
            charge: "ch_test_dl",
            payment_intent: pi,
            status: "needs_response",
            reason: "fraudulent",
            livemode: false,
            created: 1765000000,
          },
        },
      })
      return { id: `evt_test_dl_${n}`, payload }
    }

    const deliver = (payload: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": Stripe.webhooks.generateTestHeaderString({
            payload,
            secret: TEST_ENV.STRIPE_WEBHOOK_SECRET,
          }),
        },
        transformRequest: [(d: unknown) => d],
      })

    async function disputedOrder() {
      const pi = `pi_test_dl_${Date.now()}_${++seq}`
      const o = await createPaidOrder(container, STORE, {
        capture: 50,
        asStripeCheckout: true,
      })
      await pg().raw(
        `update payment set data = jsonb_build_object('payment_intent_id', ?::text)
         where payment_collection_id = (select payment_collection_id from order_payment_collection where order_id = ?)`,
        [pi, o.order_id]
      )
      return { pi, order_id: o.order_id as string }
    }

    const letter = (id: string) => oa().retrieveStripeDeadLetter(id)
    const claimReleased = (id: string) =>
      waitFor(async () => !(await oa().isStripeEventClaimed(id)) || undefined)

    /** A delivery whose booking fails: 500, letter stored, claim released. */
    async function failedDelivery(pi: string) {
      const ev = disputeEvent(pi)
      failing = true
      const r = await deliver(ev.payload)
      failing = false
      expect(r.status).toBe(500)
      await claimReleased(ev.id)
      expect(await letter(ev.id)).toMatchObject({
        status: "pending",
        reason: "processing_failed",
        related_ref: pi,
      })
      return ev
    }

    it("Stripe's retry succeeds: the letter is superseded and a replay is a no-op", async () => {
      const { pi } = await disputedOrder()
      const ev = await failedDelivery(pi)

      const retry = await deliver(ev.payload)
      expect(retry.status).toBe(200)
      expect(retry.data).toEqual({ received: true })
      expect(chargebackBookings).toBe(1)
      await waitFor(
        async () => (await letter(ev.id)).status === "superseded" || undefined
      )

      const r = await replay(ev.id)
      expect(r.status).toBe(200)
      expect(r.data).toEqual({ result: "noop", code: "already_processed" })
      expect(chargebackBookings).toBe(1)

      // superseded letters are listed under their own status, without body
      const list = await api.get(`${BASE}?status=superseded`, {
        ...ok,
        ...admin,
      })
      expect(list.status).toBe(200)
      const row = list.data.dead_letters.find((d: any) => d.id === ev.id)
      expect(row).toBeDefined()
      expect(row.raw_body).toBeUndefined()
    })

    it("two concurrent replays process the event once", async () => {
      const { pi } = await disputedOrder()
      const ev = await failedDelivery(pi)

      const [a, b] = await Promise.all([replay(ev.id), replay(ev.id)])
      const results = [a.data, b.data]
      expect(results).toContainEqual({ result: "replayed" })
      expect(results.filter((x: any) => x.result === "replayed")).toHaveLength(
        1
      )
      const other = results.find((x: any) => x.result !== "replayed") as any
      expect([
        { result: "refused", code: "in_progress" },
        { result: "noop", code: "already_replayed" },
      ]).toContainEqual(other)
      expect(chargebackBookings).toBe(1)
      expect(await letter(ev.id)).toMatchObject({
        status: "replayed",
        attempts: 1,
      })

      // the replay holds the event claim: Stripe's late retry is a duplicate
      const late = await deliver(ev.payload)
      expect(late.data).toEqual({ received: true, duplicate: true })
      expect((await replay(ev.id)).data).toEqual({
        result: "noop",
        code: "already_replayed",
      })
      expect(chargebackBookings).toBe(1)
    })

    it("the letter claim is atomic: of many parallel claims exactly one wins", async () => {
      const id = `evt_test_dl_claim_${Date.now()}`
      await oa().storeDeadLetter({
        id,
        event_type: "charge.dispute.created",
        reason: "processing_failed",
        related_ref: null,
        raw_body: "{}",
      })
      const wins = await Promise.all(
        Array.from({ length: 8 }, () => oa().claimDeadLetterForReplay(id))
      )
      expect(wins.filter(Boolean)).toHaveLength(1)
      // a crashed replay's claim can be taken again only once it is stale
      expect(await oa().claimDeadLetterForReplay(id)).toBeNull()
      expect(
        await oa().claimDeadLetterForReplay(
          id,
          new Date(Date.now() + 11 * 60 * 1000)
        )
      ).toEqual(expect.any(String))
    })

    it("a replay retaken after a crash processes the event once (IR-206 M1)", async () => {
      const { pi } = await disputedOrder()
      const ev = await failedDelivery(pi)
      const secret = TEST_ENV.STRIPE_WEBHOOK_SECRET

      // replay 1 takes the letter and the event claim, then its process
      // "dies" inside the booking (it never finishes, never releases)
      let wake!: () => void
      hang = new Promise<void>((r) => (wake = r))
      const zombie = replayDeadLetter(container, ev.id, secret)
      await waitFor(async () => (await oa().isStripeEventClaimed(ev.id)) || undefined)
      expect(await letter(ev.id)).toMatchObject({ status: "replaying" })

      // Stripe's retry meanwhile is answered as a duplicate (claim held)
      const retry = await deliver(ev.payload)
      expect(retry.data).toEqual({ received: true, duplicate: true })
      hang = null

      // after the stale window an admin retries: the claim held by the
      // letter's own crashed replay is not a delivery, so the event is
      // processed now instead of being closed as superseded
      const later = new Date(Date.now() + 11 * 60 * 1000)
      expect(await replayDeadLetter(container, ev.id, secret, later)).toEqual({
        result: "replayed",
      })
      expect(chargebackBookings).toBe(1)
      expect(await letter(ev.id)).toMatchObject({ status: "replayed" })

      // the "dead" replay wakes up late and fails: it must not undo anything
      wake()
      await zombie.catch(() => undefined)
      expect(await letter(ev.id)).toMatchObject({ status: "replayed" })
      expect(await oa().isStripeEventClaimed(ev.id)).toBe(true)
      const late = await deliver(ev.payload)
      expect(late.data).toEqual({ received: true, duplicate: true })
      expect(chargebackBookings).toBe(1)
    })

    it("a replay that still fails releases the claim and keeps the letter pending; the next one processes once", async () => {
      const { pi } = await disputedOrder()
      const ev = await failedDelivery(pi)

      failing = true
      const r1 = await replay(ev.id)
      failing = false
      expect(r1.status).toBe(422)
      expect(r1.data).toEqual({
        result: "still_failing",
        code: "processing_failed",
      })
      expect(await letter(ev.id)).toMatchObject({
        status: "pending",
        attempts: 1,
        last_error: "processing_failed",
      })
      expect(await oa().isStripeEventClaimed(ev.id)).toBe(false)

      const r2 = await replay(ev.id)
      expect(r2.data).toEqual({ result: "replayed" })
      expect(chargebackBookings).toBe(1)
      expect(await letter(ev.id)).toMatchObject({
        status: "replayed",
        attempts: 2,
        last_error: null,
      })
    })

    it("a superseded capture letter no longer blocks a dispute replay (out_of_order)", async () => {
      const { pi } = await disputedOrder()
      const capId = `evt_test_dl_cap_${Date.now()}`
      await oa().storeDeadLetter({
        id: capId,
        event_type: "checkout.session.completed",
        reason: "processing_failed",
        related_ref: pi,
        raw_body: "{}",
      })
      const ev = await failedDelivery(pi)

      const blocked = await replay(ev.id)
      expect(blocked.status).toBe(409)
      expect(blocked.data).toEqual({ result: "refused", code: "out_of_order" })
      expect(chargebackBookings).toBe(0)

      expect(await oa().supersedeDeadLetter(capId)).toBe(true)
      const r = await replay(ev.id)
      expect(r.data).toEqual({ result: "replayed" })
      expect(chargebackBookings).toBe(1)
    })

    it("retention redacts old bodies at the boundary (dry counts only); an expired letter is not replayable", async () => {
      const now = new Date()
      const closedCut = now.getTime() - 30 * DAY_MS
      const openCut = now.getTime() - 90 * DAY_MS
      const body = JSON.stringify({ email: "buyer@example.test" })
      const n = Date.now()
      const rows: [string, string, number][] = [
        [`evt_test_dl_r1_${n}`, "replayed", closedCut - 1000],
        [`evt_test_dl_r2_${n}`, "replayed", closedCut + 60_000],
        [`evt_test_dl_r3_${n}`, "superseded", closedCut - 1000],
        [`evt_test_dl_r4_${n}`, "pending", openCut - 1000],
        [`evt_test_dl_r5_${n}`, "pending", openCut + 60_000],
        [`evt_test_dl_r6_${n}`, "pending", closedCut - 1000],
      ]
      for (const [id, status, at] of rows) {
        await oa().storeDeadLetter({
          id,
          event_type: "charge.dispute.created",
          reason: "processing_failed",
          related_ref: null,
          raw_body: body,
        })
        await pg().raw(
          `update stripe_dead_letter set status = ?, updated_at = ? where id = ?`,
          [status, new Date(at), id]
        )
      }
      const state = async () =>
        Object.fromEntries(
          await Promise.all(
            rows.map(async ([id]) => {
              const l = await letter(id)
              return [id.split("_")[3], [l.status, l.raw_body === body]]
            })
          )
        )
      const before = await state()

      const dry = await runRetention(container, now, { DATA_RETENTION: "dry" })
      expect(dry?.webhook_letters_redacted).toBe(3)
      expect(await state()).toEqual(before)

      const on = await runRetention(container, now, { DATA_RETENTION: "on" })
      expect(on?.webhook_letters_redacted).toBe(3)
      expect(await state()).toEqual({
        r1: ["replayed", false],
        r2: ["replayed", true],
        r3: ["superseded", false],
        r4: ["expired", false],
        r5: ["pending", true],
        r6: ["pending", true],
      })
      expect((await letter(rows[0][0])).raw_body).toBe(REDACTED_BODY)

      // idempotent
      const again = await runRetention(container, now, { DATA_RETENTION: "on" })
      expect(again?.webhook_letters_redacted).toBe(0)

      const r = await replay(rows[3][0])
      expect(r.status).toBe(409)
      expect(r.data).toEqual({ result: "refused", code: "redacted" })
      // a later failed delivery cannot reopen a redacted superseded letter
      await oa().storeDeadLetter({
        id: rows[2][0],
        event_type: "charge.dispute.created",
        reason: "processing_failed",
        related_ref: null,
        raw_body: body,
      })
      expect((await letter(rows[2][0])).status).toBe("superseded")
    })

    it("a failed delivery after a superseding replay reopens the letter", async () => {
      const id = `evt_test_dl_reopen_${Date.now()}`
      const row = {
        id,
        event_type: "charge.dispute.created",
        reason: "processing_failed",
        related_ref: null,
        raw_body: "{}",
      }
      expect(await oa().storeDeadLetter(row)).toBe(true)
      expect(await oa().supersedeDeadLetter(id)).toBe(true)
      expect(await oa().storeDeadLetter(row)).toBe(false)
      expect((await letter(id)).status).toBe("pending")
    })

    it("needs a signed-in admin; unknown and invalid ids answer 404 and 400", async () => {
      expect((await api.get(BASE, ok)).status).toBe(401)
      expect((await api.post(`${BASE}/evt_test_x/replay`, {}, ok)).status).toBe(
        401
      )
      const unknown = await replay(`evt_test_unknown_${Date.now()}`)
      expect(unknown.status).toBe(404)
      expect((await replay("not-an-event")).status).toBe(400)
    })
  },
})
