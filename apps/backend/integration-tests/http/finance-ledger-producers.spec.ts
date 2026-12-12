import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  capturePaymentWorkflow,
  refundPaymentWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import {
  backfillLedgerRefs,
  recordOrderPaymentRefs,
} from "../../src/workflows/finance/producers"

/**
 * Ledger producers (commerce-operations.md 4.7, finding F-03) against a real
 * database and Medusa's own payment workflows and event bus. Payments use
 * Medusa's built-in system payment provider (no Stripe, no network): a
 * SIMULATED customer payment that is real Medusa payment data. Supplier
 * orders are inserted as rows in the accepted state (the acceptance flow is
 * AG-009-01's and tested there); the event is the one that flow emits.
 */

applyTestEnv()
process.env.FINANCE_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(240 * 1000)

const STORE = "sc_prod_store_a"
const FROM = "2026-01-01T00:00:00.000Z"
const TO = "2100-01-01T00:00:00.000Z"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }

    beforeEach(async () => {
      container = getContainer()
      const users = container.resolve(Modules.USER)
      const [user] = await users.listUsers({ email: "producers@example.test" })
      const u =
        user ?? (await users.createUsers({ email: "producers@example.test" }))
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

    const ledger = () => container.resolve(FINANCE_LEDGER_MODULE) as any
    const entriesOf = async (order_id: string) =>
      (await ledger().listEntries({ store_id: STORE, order_id, limit: 200 }))
        .entries as any[]

    /** Subscribers run asynchronously after the emitting workflow; wait for the expected count. */
    async function waitFor(order_id: string, n: number) {
      for (let i = 0; i < 100; i++) {
        const e = await entriesOf(order_id)
        if (e.length >= n) return e
        await new Promise((r) => setTimeout(r, 100))
      }
      return entriesOf(order_id)
    }
    /** Lets pending subscribers finish before asserting that nothing else was written. */
    const settle = () => new Promise((r) => setTimeout(r, 1500))

    async function authorizedOrder(amount: number) {
      const order = await container
        .resolve(Modules.ORDER)
        .createOrders({ currency_code: "eur", sales_channel_id: STORE })
      const payments = container.resolve(Modules.PAYMENT)
      const [pc] = await payments.createPaymentCollections([
        { currency_code: "eur", amount },
      ])
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: order.id },
        [Modules.PAYMENT]: { payment_collection_id: pc.id },
      })
      const session = await payments.createPaymentSession(pc.id, {
        provider_id: "pp_system_default",
        amount,
        currency_code: "eur",
        data: {},
      })
      const payment = (await payments.authorizePaymentSession(session.id, {}))!
      return { order_id: order.id, payment_id: payment.id }
    }

    const recon = async (order_id: string) => {
      const r = await api.post(
        "/admin/ac/finance/reconciliations",
        { store_id: STORE, from: FROM, to: TO, order_ids: [order_id] },
        { ...ok, ...admin }
      )
      expect(r.status).toBe(201)
      return (r.data.discrepancies as any[]).filter(
        (d) => d.order_id === order_id
      )
    }

    it("payment.captured and payment.refunded write one reference per capture and refund; recon is clean", async () => {
      const o = await authorizedOrder(20)
      await capturePaymentWorkflow(container).run({
        input: { payment_id: o.payment_id, amount: 20 },
      })
      const afterCapture = await waitFor(o.order_id, 1)
      expect(afterCapture).toHaveLength(1)
      expect(afterCapture[0]).toMatchObject({
        kind: "customer_capture_ref",
        amount_minor: 2000,
        currency: "eur",
        status: "confirmed",
        source: "medusa",
        recorded_by: "ac_ledger_producer",
      })

      await refundPaymentWorkflow(container).run({
        input: { payment_id: o.payment_id, amount: 5 },
      })
      const after = await waitFor(o.order_id, 2)
      expect(after).toHaveLength(2)
      const refund = after.find((e) => e.kind === "customer_refund_ref")
      const payment = await container
        .resolve(Modules.PAYMENT)
        .retrievePayment(o.payment_id, { relations: ["refunds", "captures"] })
      expect(refund).toMatchObject({
        amount_minor: -500,
        source_ref: payment.refunds![0].id,
        idempotency_key: `${STORE}:customer_refund_ref:${payment.refunds![0].id}:v1`,
      })
      expect(
        after.find((e) => e.kind === "customer_capture_ref").source_ref
      ).toBe(payment.captures![0].id)

      // Replays: the direct producer, order.placed and payment events again.
      const again = await recordOrderPaymentRefs(container, o.order_id, "test")
      expect(again.created).toEqual([])
      expect(again.existing).toHaveLength(2)
      expect(again.failed).toEqual([])
      const bus = container.resolve(Modules.EVENT_BUS)
      await bus.emit({ name: "order.placed", data: { id: o.order_id } })
      await bus.emit({ name: "payment.captured", data: { id: o.payment_id } })
      await settle()
      expect(await entriesOf(o.order_id)).toHaveLength(2)

      expect(await recon(o.order_id)).toEqual([])
    })

    it("order.placed records a payment captured before the order existed", async () => {
      const o = await authorizedOrder(12)
      // Captured through the module (as during cart completion): no payment.captured event.
      await container
        .resolve(Modules.PAYMENT)
        .capturePayment({ payment_id: o.payment_id, amount: 12 })
      await settle()
      expect(await entriesOf(o.order_id)).toHaveLength(0)
      // Without the producer, recon reports the gap F-03 describes.
      expect((await recon(o.order_id)).map((d) => d.code)).toEqual([
        "capture_ref_mismatch",
      ])
      await container
        .resolve(Modules.EVENT_BUS)
        .emit({ name: "order.placed", data: { id: o.order_id } })
      const e = await waitFor(o.order_id, 1)
      expect(e.map((x) => [x.kind, x.amount_minor])).toEqual([
        ["customer_capture_ref", 1200],
      ])
      expect(await recon(o.order_id)).toEqual([])
    })

    it("ac.supplier_order.accepted writes the confirmed supplier cost once; recon checks accepted supplier orders", async () => {
      const order = await container
        .resolve(Modules.ORDER)
        .createOrders({ currency_code: "eur", sales_channel_id: STORE })
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      const row = (id: string, cost: number | null) => ({
        id,
        order_id: order.id,
        store_id: STORE,
        supplier_id: `sup_${id}`,
        connector_id: "conn_sim",
        connector_kind: "simulation",
        status: "accepted",
        idempotency_key: `key_${id}`,
        external_order_ref: `ext_${id}`,
        currency: "eur",
        destination_country: "nl",
        expected_cost_minor: 1500,
        confirmed_cost_minor: cost,
      })
      await pg("supplier_order").insert([
        row("supord_prod_1", 1400),
        row("supord_prod_2", null),
      ])
      const accepted = (id: string) => ({
        event_id: `acevt_${id}`,
        type: "ac.supplier_order.accepted",
        version: 1,
        occurred_at: "2026-12-11T10:00:00.000Z",
        source: "supplier_order",
        store_id: STORE,
        correlation_id: order.id,
        idempotency_key: `key_${id}`,
        entity: { order_id: order.id, supplier_order_id: id },
        payload: {},
      })
      const bus = container.resolve(Modules.EVENT_BUS)
      for (const id of ["supord_prod_1", "supord_prod_2", "supord_prod_1"])
        await bus.emit({
          name: "ac.supplier_order.accepted",
          data: accepted(id),
        })
      await waitFor(order.id, 1)
      await settle()
      const e = await entriesOf(order.id)
      expect(e).toHaveLength(1)
      expect(e[0]).toMatchObject({
        kind: "supplier_cost",
        supplier_order_id: "supord_prod_1",
        amount_minor: -1400,
        source: "simulation",
        status: "confirmed",
        idempotency_key: `${STORE}:supplier_cost:supord_prod_1:v1`,
      })
      // An event naming another store reads nothing (the module is store scoped).
      await bus.emit({
        name: "ac.supplier_order.accepted",
        data: { ...accepted("supord_prod_1"), store_id: "sc_other_store" },
      })
      await settle()
      expect(
        (await ledger().listEntries({ store_id: "sc_other_store", limit: 10 }))
          .count
      ).toBe(0)

      const found = await recon(order.id)
      expect(found.map((d) => [d.code, d.ref])).toEqual([
        ["supplier_cost_missing", "supord_prod_2"],
      ])
    })

    it("the backfill replays refs whose events were lost, once", async () => {
      const o = await authorizedOrder(9)
      // Module calls emit no events: the capture and the acceptance are "lost".
      await container
        .resolve(Modules.PAYMENT)
        .capturePayment({ payment_id: o.payment_id, amount: 9 })
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      await pg("supplier_order").insert({
        id: "supord_backfill_1",
        order_id: o.order_id,
        store_id: STORE,
        supplier_id: "sup_backfill",
        connector_id: "conn_sim",
        connector_kind: "simulation",
        status: "shipped",
        idempotency_key: "key_backfill_1",
        external_order_ref: "ext_backfill_1",
        currency: "eur",
        destination_country: "nl",
        expected_cost_minor: 500,
        confirmed_cost_minor: 450,
      })
      await settle()
      expect(await entriesOf(o.order_id)).toHaveLength(0)
      const since = new Date(Date.now() - 3_600_000)
      const first = await backfillLedgerRefs(container, { since })
      expect(first.failed).toBe(0)
      const e = await entriesOf(o.order_id)
      expect(e.map((x) => [x.kind, x.amount_minor, x.source]).sort()).toEqual([
        ["customer_capture_ref", 900, "medusa"],
        ["supplier_cost", -450, "simulation"],
      ])
      const second = await backfillLedgerRefs(container, { since })
      expect(second.created).toBe(0)
      expect(await entriesOf(o.order_id)).toHaveLength(2)
      expect(await recon(o.order_id)).toEqual([])
    })
  },
})
