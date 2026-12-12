import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { OPS_EXCEPTION_MODULE } from "../../src/modules/ops-exception"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"

/**
 * Finance ledger, reconciliation and exception queue admin API
 * (commerce-operations.md 4.6 and 4.7). Medusa payments are created with
 * Medusa's built-in system payment provider (no Stripe, no network): a
 * SIMULATED customer payment that is real Medusa payment data, read back
 * through Query by the reconciliation workflow.
 */

applyTestEnv()
process.env.FINANCE_ADMIN_RATE_LIMIT = "1000"
process.env.EXCEPTIONS_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(240 * 1000)

const STORE_A = "sc_fin_store_a"
const STORE_B = "sc_fin_store_b"
const FROM = "2026-01-01T00:00:00.000Z"
const TO = "2100-01-01T00:00:00.000Z"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const get = (p: string, h = admin) => api.get(p, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(p, b, { ...ok, ...h })

    beforeEach(async () => {
      container = getContainer()
      const [user] = await container
        .resolve(Modules.USER)
        .listUsers({ email: "finance-routes@example.test" })
      const u =
        user ??
        (await container
          .resolve(Modules.USER)
          .createUsers({ email: "finance-routes@example.test" }))
      const bearer = (actor_id: string) => ({
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: actor_id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      })
      admin = bearer(u.id)
      ghost = bearer("user_deleted")
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "finance test key",
        type: "secret",
        created_by: u.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
    })

    /** A Medusa order of a store with a captured (and optionally refunded) system-provider payment. */
    async function paidOrder(
      store: string,
      capture: number,
      refunds: number[] = []
    ) {
      const order = await container
        .resolve(Modules.ORDER)
        .createOrders({ currency_code: "eur", sales_channel_id: store })
      const payments = container.resolve(Modules.PAYMENT)
      const [pc] = await payments.createPaymentCollections([
        { currency_code: "eur", amount: capture },
      ])
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: order.id },
        [Modules.PAYMENT]: { payment_collection_id: pc.id },
      })
      const session = await payments.createPaymentSession(pc.id, {
        provider_id: "pp_system_default",
        amount: capture,
        currency_code: "eur",
        data: {},
      })
      const payment = (await payments.authorizePaymentSession(session.id, {}))!
      await payments.capturePayment({ payment_id: payment.id, amount: capture })
      for (const r of refunds)
        await payments.refundPayment({ payment_id: payment.id, amount: r })
      const refreshed = await payments.retrievePayment(payment.id, {
        relations: ["refunds"],
      })
      return {
        order_id: order.id,
        refund_ids: (refreshed.refunds ?? []).map((r: { id: string }) => r.id),
      }
    }

    const ledger = () => container.resolve(FINANCE_LEDGER_MODULE) as any
    const ref = (
      store: string,
      order_id: string,
      kind: string,
      amount_minor: number,
      key: string,
      source_ref = key
    ) =>
      ledger().record({
        store_id: store,
        order_id,
        kind,
        amount_minor,
        currency: "eur",
        status: "confirmed",
        source: "medusa",
        source_ref,
        idempotency_key: key,
        occurred_at: new Date().toISOString(),
        recorded_by: "system_test",
      })

    describe("auth and validation", () => {
      it("decision routes reject API keys and deleted users with 403; reads accept API keys", async () => {
        const adj = {
          kind: "adjustment",
          store_id: STORE_A,
          amount_minor: -5,
          currency: "eur",
          status: "confirmed",
          source_ref: "r",
          idempotency_key: "auth-adj",
          occurred_at: FROM,
        }
        for (const h of [apiKey, ghost]) {
          expect((await post("/admin/ac/finance/entries", adj, h)).status).toBe(
            403
          )
          expect(
            (
              await post(
                "/admin/ac/finance/reconciliations",
                { store_id: STORE_A, from: FROM, to: TO },
                h
              )
            ).status
          ).toBe(403)
          expect(
            (
              await post(
                "/admin/ac/exceptions/opsexc_x/resolve",
                { store_id: STORE_A, note_code: "investigated" },
                h
              )
            ).status
          ).toBe(403)
          expect(
            (
              await post(
                "/admin/ac/exceptions/opsexc_x/dismiss",
                { store_id: STORE_A, note_code: "investigated" },
                h
              )
            ).status
          ).toBe(403)
          expect(
            (
              await post(
                "/admin/ac/exceptions/opsexc_x/note",
                { store_id: STORE_A, note_code: "investigated" },
                h
              )
            ).status
          ).toBe(403)
        }
        expect(
          (await get(`/admin/ac/finance/entries?store_id=${STORE_A}`, apiKey))
            .status
        ).toBe(200)
        expect(
          (await get(`/admin/ac/exceptions?store_id=${STORE_A}`, apiKey)).status
        ).toBe(200)
        expect(
          (await api.get(`/admin/ac/exceptions?store_id=${STORE_A}`, ok)).status
        ).toBe(401)
      })

      it("requires a store scope and strict bodies", async () => {
        expect((await get("/admin/ac/finance/entries")).data.code).toBe(
          "invalid_request"
        )
        expect((await get("/admin/ac/exceptions")).status).toBe(400)
        expect((await get(`/admin/ac/finance/entries.csv`)).status).toBe(400)
        const bad = await post("/admin/ac/finance/entries", {
          kind: "supplier_cost",
          store_id: STORE_A,
          amount_minor: -1,
          currency: "eur",
          status: "confirmed",
          source_ref: "r",
          idempotency_key: "k",
          occurred_at: FROM,
        })
        expect(bad.status).toBe(400)
        expect(
          (
            await post("/admin/ac/finance/entries", {
              kind: "adjustment",
              store_id: STORE_A,
              amount_minor: 1.5,
              currency: "eur",
              status: "confirmed",
              source_ref: "r",
              idempotency_key: "k",
              occurred_at: FROM,
            })
          ).status
        ).toBe(400)
        expect(
          (
            await post("/admin/ac/finance/reconciliations", {
              store_id: STORE_A,
              from: TO,
              to: FROM,
            })
          ).status
        ).toBe(400)
      })
    })

    describe("ledger entries", () => {
      it("records adjustments idempotently, corrects them, lists with totals and exports CSV", async () => {
        const adj = {
          kind: "adjustment",
          store_id: STORE_A,
          order_id: "order_x",
          amount_minor: -250,
          currency: "eur",
          status: "confirmed",
          source_ref: "-cmd:calc",
          idempotency_key: "adj-1",
          occurred_at: "2026-12-01T10:00:00.000Z",
        }
        const first = await post("/admin/ac/finance/entries", adj)
        expect(first.status).toBe(201)
        expect(first.data.entry).toMatchObject({
          kind: "adjustment",
          source: "admin",
          amount_minor: -250,
        })
        const again = await post("/admin/ac/finance/entries", adj)
        expect([again.status, again.data.entry.id]).toEqual([
          200,
          first.data.entry.id,
        ])
        expect(
          (
            await post("/admin/ac/finance/entries", {
              ...adj,
              amount_minor: -1,
            })
          ).status
        ).toBe(409)
        // Formula characters outside the reference alphabet never reach storage.
        expect(
          (
            await post("/admin/ac/finance/entries", {
              ...adj,
              source_ref: "=HYPERLINK(1)",
              idempotency_key: "adj-f",
            })
          ).status
        ).toBe(400)

        const corr = {
          kind: "correction",
          store_id: STORE_A,
          corrects_entry_id: first.data.entry.id,
          amount_minor: 50,
          currency: "eur",
          source_ref: "fix",
          idempotency_key: "corr-1",
          occurred_at: "2026-12-01T11:00:00.000Z",
        }
        expect((await post("/admin/ac/finance/entries", corr)).status).toBe(201)
        expect(
          (
            await post("/admin/ac/finance/entries", {
              ...corr,
              store_id: STORE_B,
              idempotency_key: "corr-2",
            })
          ).status
        ).toBe(404)
        expect(
          (
            await post("/admin/ac/finance/entries", {
              ...corr,
              currency: "usd",
              idempotency_key: "corr-3",
            })
          ).data.code
        ).toBe("currency_mismatch")
        expect(
          (
            await post("/admin/ac/finance/entries", {
              ...corr,
              amount_minor: 500,
              idempotency_key: "corr-4",
            })
          ).data.code
        ).toBe("correction_flips_sign")

        const list = await get(
          `/admin/ac/finance/entries?store_id=${STORE_A}&order_id=order_x`
        )
        expect(list.data.count).toBe(2)
        expect(list.data.totals[0].confirmed.adjustment).toBe(-200)
        expect(
          (await get(`/admin/ac/finance/entries?store_id=${STORE_B}`)).data
            .count
        ).toBe(0)

        const csv = await get(
          `/admin/ac/finance/entries.csv?store_id=${STORE_A}&from=${FROM}&to=${TO}`
        )
        expect(csv.status).toBe(200)
        expect(csv.headers["content-type"]).toContain("text/csv")
        const lines = String(csv.data).split("\r\n")
        expect(lines[0].startsWith("id,store_id,order_id")).toBe(true)
        expect(lines).toHaveLength(4)
        expect(lines[1]).toContain(",'-cmd:calc,")
        expect(lines[1]).toContain(",-250,")
        expect(String(csv.data)).not.toContain("@example")
        expect(
          String(
            (await get(`/admin/ac/finance/entries.csv?store_id=${STORE_B}`))
              .data
          ).split("\r\n")
        ).toHaveLength(2)
      })

      it("listing never fails on stored data; admin keys live in their own namespace (SEC-0915-07, -15)", async () => {
        const order_id = "order_overflow"
        for (const i of [1, 2]) {
          const w = await post("/admin/ac/finance/entries", {
            kind: "adjustment",
            store_id: STORE_A,
            order_id,
            amount_minor: Number.MAX_SAFE_INTEGER,
            currency: "eur",
            status: "confirmed",
            source_ref: `ovf-${i}`,
            idempotency_key: `ovf-${i}`,
            occurred_at: "2026-12-01T10:00:00.000Z",
          })
          expect(w.status).toBe(201)
          expect(w.data.entry.idempotency_key).toBe(`admin:${STORE_A}:ovf-${i}`)
        }
        const r = await get(
          `/admin/ac/finance/entries?store_id=${STORE_A}&order_id=${order_id}`
        )
        expect(r.status).toBe(200)
        expect(r.data.count).toBe(2)
        expect(r.data.totals[0]).toMatchObject({
          overflow: true,
          confirmed: { adjustment: null, net: null },
        })
        // A system writer's key is never taken by an admin write.
        const sys = await ref(STORE_A, order_id, "adjustment", 1, "ovf-1")
        expect(sys.created).toBe(true)
      })

      it("the database refuses updates and deletes of ledger rows", async () => {
        const { entry } = await ref(
          STORE_A,
          "order_db",
          "adjustment",
          10,
          "db-guard"
        )
        const pg = container.resolve(
          ContainerRegistrationKeys.PG_CONNECTION
        ) as any
        await expect(
          pg.raw(`update financial_entry set amount_minor = 0 where id = ?`, [
            entry.id,
          ])
        ).rejects.toThrow(/finance_ledger_insert_only/)
        await expect(
          pg.raw(`delete from financial_entry where id = ?`, [entry.id])
        ).rejects.toThrow(/finance_ledger_insert_only/)
      })
    })

    describe("reconciliation", () => {
      it("a consistent ledger yields no discrepancy and no exception", async () => {
        const o = await paidOrder(STORE_A, 40, [15])
        await ref(
          STORE_A,
          o.order_id,
          "customer_capture_ref",
          4000,
          `cap:${o.order_id}`
        )
        await ref(
          STORE_A,
          o.order_id,
          "customer_refund_ref",
          -1500,
          `ref:${o.refund_ids[0]}`,
          o.refund_ids[0]
        )
        const r = await post("/admin/ac/finance/reconciliations", {
          store_id: STORE_A,
          from: FROM,
          to: TO,
        })
        expect(r.status).toBe(201)
        expect(r.data.discrepancies).toEqual([])
        expect(r.data.run.summary).toMatchObject({
          orders: 1,
          discrepancies: 0,
          supplier_cost_check: "not_run_no_source",
        })
        expect(
          (await get(`/admin/ac/exceptions?store_id=${STORE_A}`)).data.count
        ).toBe(0)
      })

      it("finds mismatches against Medusa, opens deduped exceptions, isolates stores", async () => {
        const o = await paidOrder(STORE_A, 50, [10])
        await ref(
          STORE_A,
          o.order_id,
          "customer_capture_ref",
          4500,
          `cap:${o.order_id}`
        )
        const r = await post("/admin/ac/finance/reconciliations", {
          store_id: STORE_A,
          from: FROM,
          to: TO,
        })
        expect(r.status).toBe(201)
        expect(
          r.data.discrepancies.map((d: any) => [
            d.code,
            d.expected_minor,
            d.actual_minor,
          ])
        ).toEqual([
          ["capture_ref_mismatch", 5000, 4500],
          ["refund_ref_missing", 1000, 0],
        ])
        expect(r.data.exceptions.every((x: any) => x.created)).toBe(true)
        // Medusa is untouched: the capture is still 50.
        const facts = await container
          .resolve(ContainerRegistrationKeys.QUERY)
          .graph({
            entity: "order",
            fields: ["payment_collections.payments.captures.amount"],
            filters: { id: o.order_id },
          })
        expect(
          Number(
            facts.data[0].payment_collections![0]!.payments![0]!.captures![0]!
              .amount
          )
        ).toBe(50)

        const again = await post("/admin/ac/finance/reconciliations", {
          store_id: STORE_A,
          from: FROM,
          to: TO,
        })
        expect(again.data.exceptions.map((x: any) => x.created)).toEqual([
          false,
          false,
        ])
        expect(again.data.exceptions.map((x: any) => x.exception_id)).toEqual(
          r.data.exceptions.map((x: any) => x.exception_id)
        )

        const runId = r.data.run.id
        expect(
          (
            await get(
              `/admin/ac/finance/reconciliations/${runId}?store_id=${STORE_A}`
            )
          ).data.run.discrepancies
        ).toHaveLength(2)
        expect(
          (
            await get(
              `/admin/ac/finance/reconciliations/${runId}?store_id=${STORE_B}`
            )
          ).status
        ).toBe(404)
        expect(
          (
            await get(
              `/admin/ac/finance/reconciliations/bad%20id?store_id=${STORE_A}`
            )
          ).status
        ).toBe(404)

        const list = await get(
          `/admin/ac/exceptions?store_id=${STORE_A}&kind=reconciliation_discrepancy`
        )
        expect(list.data.count).toBe(2)
        expect(
          (await get(`/admin/ac/exceptions?store_id=${STORE_B}`)).data.count
        ).toBe(0)
        const excId = r.data.exceptions[0].exception_id
        const one = await get(
          `/admin/ac/exceptions/${excId}?store_id=${STORE_A}`
        )
        expect(one.data.exception).toMatchObject({
          kind: "reconciliation_discrepancy",
          severity: "high",
          status: "open",
        })
        expect(one.data.exception.events.map((e: any) => e.action)).toEqual([
          "opened",
        ])
        expect(
          (await get(`/admin/ac/exceptions/${excId}?store_id=${STORE_B}`))
            .status
        ).toBe(404)
      })

      it("flags refunds above captures and refuses an explicit order of another store", async () => {
        const o = await paidOrder(STORE_A, 20)
        await ref(
          STORE_A,
          o.order_id,
          "customer_capture_ref",
          2000,
          `cap:${o.order_id}`
        )
        await ref(
          STORE_A,
          o.order_id,
          "customer_refund_ref",
          -2500,
          "ref-over",
          "re_not_in_medusa"
        )
        const r = await post("/admin/ac/finance/reconciliations", {
          store_id: STORE_A,
          from: FROM,
          to: TO,
        })
        expect(r.data.discrepancies.map((d: any) => d.code)).toEqual([
          "refunds_exceed_captures",
          "refund_ref_unmatched",
        ])
        const critical = await get(
          `/admin/ac/exceptions?store_id=${STORE_A}&severity=critical`
        )
        expect(critical.data.count).toBe(1)

        const other = await paidOrder(STORE_B, 10)
        const refused = await post("/admin/ac/finance/reconciliations", {
          store_id: STORE_A,
          from: FROM,
          to: TO,
          order_ids: [other.order_id],
        })
        expect([refused.status, refused.data.code]).toEqual([
          404,
          "order_not_in_store",
        ])
      })
    })

    describe("exception decisions", () => {
      it("resolve, dismiss and note by an admin user, store scoped, once", async () => {
        const svc = container.resolve(OPS_EXCEPTION_MODULE) as any
        const base = {
          kind: "tracking_missing",
          severity: "low",
          store_id: STORE_A,
          subject_type: "shipment",
          subject_id: "shp_1",
          reason_code: "no_tracking",
          evidence: {},
          responsible_role: "operations",
          recommended_action: "ask_supplier",
          retry_eligible: false,
          approval_required: false,
        }
        const a = await svc.open({ ...base, dedupe_key: "http:a" })
        const b = await svc.open({ ...base, dedupe_key: "http:b" })
        expect(
          (
            await post(`/admin/ac/exceptions/${a.id}/note`, {
              store_id: STORE_A,
              note_code: "waiting_on_supplier",
            })
          ).status
        ).toBe(201)
        expect(
          (
            await post(`/admin/ac/exceptions/${a.id}/resolve`, {
              store_id: STORE_B,
              note_code: "investigated",
            })
          ).status
        ).toBe(404)
        expect(
          (
            await post(`/admin/ac/exceptions/${a.id}/resolve`, {
              store_id: STORE_A,
              note_code: "free text",
            })
          ).status
        ).toBe(400)
        const res = await post(`/admin/ac/exceptions/${a.id}/resolve`, {
          store_id: STORE_A,
          note_code: "fixed_upstream",
        })
        expect(res.data.exception.status).toBe("resolved")
        expect(
          (
            await post(`/admin/ac/exceptions/${a.id}/dismiss`, {
              store_id: STORE_A,
              note_code: "duplicate",
            })
          ).status
        ).toBe(409)
        expect(
          (
            await post(`/admin/ac/exceptions/${b.id}/dismiss`, {
              store_id: STORE_A,
              note_code: "duplicate",
            })
          ).data.exception.status
        ).toBe("dismissed")
        expect(
          (
            await post(`/admin/ac/exceptions/bad%20id/dismiss`, {
              store_id: STORE_A,
              note_code: "duplicate",
            })
          ).status
        ).toBe(404)
        const hist = await get(
          `/admin/ac/exceptions/${a.id}?store_id=${STORE_A}`
        )
        expect(
          hist.data.exception.events.map((e: any) => [e.action, e.actor_type])
        ).toEqual([
          ["opened", "system"],
          ["note", "admin"],
          ["resolved", "admin"],
        ])
        expect(
          (await get(`/admin/ac/exceptions?store_id=${STORE_A}&status=open`))
            .data.count
        ).toBe(0)

        // SEC-0915-08: approval-required exceptions are never dismissed.
        const c = await svc.open({
          ...base,
          dedupe_key: "http:c",
          kind: "operating_cycle_failed",
          approval_required: true,
        })
        const no = await post(`/admin/ac/exceptions/${c.id}/dismiss`, {
          store_id: STORE_A,
          note_code: "accepted_risk",
        })
        expect([no.status, no.data.code]).toEqual([403, "approval_required"])
        expect(
          (
            await post(`/admin/ac/exceptions/${c.id}/resolve`, {
              store_id: STORE_A,
              note_code: "duplicate",
            })
          ).status
        ).toBe(400)
        expect(
          (
            await post(`/admin/ac/exceptions/${c.id}/resolve`, {
              store_id: STORE_A,
              note_code: "accepted_risk",
            })
          ).data.exception.status
        ).toBe("resolved")
      })
    })
  },
})
