import { execSync } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  TEST_ENV,
  TEST_EMAIL,
  waitFor,
  WEBHOOK_PATH,
} from "../../helpers"
import { StripeFixtureServer } from "../../fixtures/stripe-fixture-server"
import { seedDemo, type SeedResult } from "../../../src/scripts/seed-demo"
import {
  DenyAllGovernance,
  GOVERNANCE_PORT_KEY,
  resolveGovernance,
} from "../../../src/lib/ops/governance-port"
import { EXCEPTION_PORT_KEY } from "../../../src/lib/ops/exception-port"
import {
  resolveConnectors,
  sharedSimulationConnector,
} from "../../../src/lib/supplier-orders/registry"
import {
  ORDER_FACTS_KEY,
  ROUTING_OFFERS_KEY,
} from "../../../src/workflows/supplier-orders/sources"
import { majorToMinor } from "../../../src/lib/finance/medusa-facts"
import { acmeTestSupplier } from "../../../src/lib/supplier/connectors/examples/acme-test"
import { SUPPLIER_MODULE } from "../../../src/modules/supplier"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../src/modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../../../src/modules/supplier-offer"
import { AC_NOTIFICATIONS_MODULE } from "../../../src/modules/notifications"
import {
  PHASE_A_ADVERSARIAL,
  PHASE_A_STEPS,
  SimulationRecorder,
  renderReport,
  type Finding,
} from "../../../src/lib/simulation"

/**
 * AG-015-02 phase A: the PROMPT-009 controlled scenario (owner prompt 26,
 * steps 1-13) and the phase A adversarial set (26 "also verify", 121),
 * against wave 1 as integrated on claude/prompt-009-015-wave-1.
 *
 * Nothing is faked inside our system: the REAL governance module answers
 * every authorize call (resolveGovernance finds it; no port is registered by
 * this spec), exceptions go to the real ops_exception module, money to the
 * real ledger, order facts come from Medusa (the default source) and routing
 * offers from the PROMPT-004 supplier modules (the default source), filled
 * with synthetic rows through those modules' public create methods.
 *
 * External stand-ins, each labelled in the run report: the Stripe FIXTURE
 * server with locally signed webhooks, the process-wide SIMULATION supplier
 * connector (the default registry outside production) and the in-memory mail
 * transport. No live service, no money, no personal data.
 *
 * Run alone: pnpm test:integration:http --testMatch '<rootDir>/integration-tests/http/simulation/phase-a.spec.ts'
 * (the default testMatch only covers integration-tests/http/*.spec.ts). The
 * run writes docs/org/reports/PROMPT-009-015/simulation/phase-a-run.md unless
 * SIMULATION_REPORT=off.
 */

applyTestEnv()
process.env.AC_ENVIRONMENT = "test"
process.env.MAIL_TRANSPORT = "memory"
for (const k of [
  "SUPPLIER_ORDERS_ADMIN_RATE_LIMIT",
  "FINANCE_ADMIN_RATE_LIMIT",
  "EXCEPTIONS_ADMIN_RATE_LIMIT",
  "GOVERNANCE_ADMIN_RATE_LIMIT",
])
  process.env[k] = "100000"
jest.setTimeout(300 * 1000)

/** The AG-015-F01 fix (paid-order cancel guard) is on this base. */
const F01_FIX_PRESENT = existsSync(
  resolve(__dirname, "../../../src/api/guards/paid-order-cancel.ts")
)

const SUP = "acme-sim"
const STORE_B = "sc_simulation_store_b"
const FROM = "2026-01-01T00:00:00.000Z"
const TO = "2100-01-01T00:00:00.000Z"
const SO = "/admin/ac/supplier-orders"
const PP_REFUNDS = "/admin/ac/post-purchase/refunds"

const scenario = new SimulationRecorder(
  "Phase A: PROMPT-009 controlled scenario (owner prompt 26, steps 1-13)",
  PHASE_A_STEPS
)
const adversarial = new SimulationRecorder(
  "Phase A: adversarial set (owner prompt 26 and 121)",
  PHASE_A_ADVERSARIAL
)

/** Defects outside this package; `reproduced` is set by the probes below. */
const findings: Record<string, Finding> = {
  "F-01": {
    id: "F-01",
    severity: "high",
    owner: "stripe-checkout / order operations (refund package AG-009-03)",
    text: "POST /admin/orders/:id/cancel on a paid order answers 200 and cancels the order and its payment collection, but the captured amount stays captured with no refund: our Stripe provider refuses automated refunds (warn payment.refund_required) and Medusa's cancel workflow does not fail on it. No exception is opened for the order, and recon-v1 has no rule for captured money on a cancelled order. Fix: task/AG-015-F01-paid-cancel-refund (409 refund_required plus a cancellation_conflict exception). The probe F-01 in this spec is a known failure (it.failing) until that fix is on the base, then asserts the new behaviour.",
    reproduced: null,
  },
  "F-02": {
    id: "F-02",
    severity: "medium",
    owner: "supplier orders (AG-009-01) with governance (AG-011-01)",
    text: "After a timeout-after-accept, POST /supplier-orders/:id/reconcile answers accepted, but the real governance module refuses confirm(succeeded) on the uncertain reservation (confirm_conflict, contract 6.1), so the reservation stays uncertain and counts as spent until an admin calls /governance/reservations/:id/resolve. The fake ports in supplier-orders.spec.ts do not show this; nothing points the admin at it.",
    reproduced: null,
  },
  "F-03": {
    id: "F-03",
    severity: "medium",
    owner: "finance ledger (AG-009-02) and supplier orders (AG-009-01)",
    text: "No producer writes ledger entries: a paid order has no customer_capture_ref and an accepted supplier order no supplier_cost, so recon-v1 reports capture_ref_mismatch for every paid order and its supplier-cost check is not run (no accepted-supplier-order source). The simulation records both references itself (labelled).",
    reproduced: null,
  },
  "F-04": {
    id: "F-04",
    severity: "low",
    owner: "CEO (jest.config.js)",
    text: "The HTTP testMatch is integration-tests/http/*.spec.[jt]s, so specs in integration-tests/http/simulation/ (this package's owned path) never run in CI. Proposed: **/integration-tests/http/**/*.spec.[jt]s, or run this spec with an explicit --testMatch.",
    reproduced: true,
  },
  "F-05": {
    id: "F-05",
    severity: "low",
    owner: "supplier orders (AG-009-01)",
    text: "medusaRoutingOffers calls suppliersModule.listSuppliers({id: [...]}, {take}), but listSuppliers only filters by status, so every routing reads all suppliers; correct result, wasted reads at scale (code reading, not measured).",
    reproduced: null,
  },
}

const stripe = new StripeFixtureServer()
beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
})
afterAll(async () => {
  await stripe.stop()
  if (process.env.SIMULATION_REPORT === "off") return
  let base = "unknown commit"
  try {
    base = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim()
  } catch {
    // not a git checkout
  }
  const dir = resolve(
    __dirname,
    "../../../../../docs/org/reports/PROMPT-009-015/simulation"
  )
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "phase-a-run.md"),
    renderReport(
      [scenario, adversarial],
      {
        run_at: new Date().toISOString(),
        base: `commit ${base}`,
        command:
          "pnpm test:integration:http --testMatch '<rootDir>/integration-tests/http/simulation/phase-a.spec.ts'",
        environment: "AC_ENVIRONMENT=test, local Postgres and Redis",
      },
      Object.values(findings)
    ) + "\n"
  )
})

/** One step of a recorder as one Jest test; todo steps show as it.todo. */
function step(
  rec: SimulationRecorder,
  id: string,
  fn: (ev: (line: string) => void) => Promise<void>
) {
  const s = rec.list().find((r) => r.step.id === id)!.step
  const name = `${s.id} [${s.label}] ${s.title}`
  if (s.label === "todo") return it.todo(`${name} (blocked: ${s.blocked_by})`)
  it(name, () => rec.run(id, fn))
}

/**
 * Ordered steps that share state. The test runner restores the database
 * snapshot before every test, so a scenario runs as ONE test that records
 * each step separately; the first failure stops it and later steps stay
 * NOT REACHED in the report. Todo steps are listed as it.todo.
 */
function scenarioTest(
  title: string,
  rec: SimulationRecorder,
  steps: [string, (ev: (line: string) => void) => Promise<void>][]
) {
  for (const r of rec.list())
    if (r.step.label === "todo")
      it.todo(
        `${r.step.id} [todo] ${r.step.title} (blocked: ${r.step.blocked_by})`
      )
  it(title, async () => {
    for (const [id, fn] of steps) await rec.run(id, fn)
  })
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let STORE_A = ""
    let admin: { headers: Record<string, string> }
    let approver: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const connector = () => sharedSimulationConnector()

    const storeHeaders = () => ({
      "x-publishable-api-key": seed.publishable_key,
    })
    const sget = (path: string) =>
      api.get(path, { ...ok, headers: storeHeaders() })
    const spost = (path: string, body: unknown = {}) =>
      api.post(path, body, { ...ok, headers: storeHeaders() })
    const aget = (path: string, h = admin) => api.get(path, { ...ok, ...h })
    const apost = (path: string, body: unknown, h = admin) =>
      api.post(path, body, { ...ok, ...h })
    const deliver = (payload: string, header: string) =>
      api.post(WEBHOOK_PATH, payload, {
        ...ok,
        headers: {
          "content-type": "application/json",
          "stripe-signature": header,
        },
        transformRequest: [(d: unknown) => d],
      })
    const query = () =>
      container.resolve(ContainerRegistrationKeys.QUERY) as any

    async function variant(sku: string) {
      const { data } = await query().graph({
        entity: "product_variant",
        fields: ["id", "product_id"],
        filters: { sku },
      })
      return data[0] as { id: string; product_id: string }
    }

    /** Storefront cart through the public store routes, ready for checkout. */
    async function startedCart(sku: string, quantity: number) {
      const cart = await spost("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(cart.status).toBe(200)
      const cartId = cart.data.cart.id as string
      const add = await spost(`/store/carts/${cartId}/line-items`, {
        variant_id: (await variant(sku)).id,
        quantity,
      })
      expect(add.status).toBe(200)
      expect(
        (
          await spost(`/store/carts/${cartId}`, {
            email: TEST_EMAIL,
            shipping_address: NL_ADDRESS,
            billing_address: NL_ADDRESS,
          })
        ).status
      ).toBe(200)
      const opts = await sget(`/store/shipping-options?cart_id=${cartId}`)
      expect(
        (
          await spost(`/store/carts/${cartId}/shipping-methods`, {
            option_id: opts.data.shipping_options[0].id,
          })
        ).status
      ).toBe(200)
      const start = await spost(`/store/ac/checkout/${cartId}/start`)
      expect(start.status).toBe(200)
      const { data } = await query().graph({
        entity: "cart",
        fields: ["payment_collection.payment_sessions.data"],
        filters: { id: cartId },
      })
      const csId = data[0].payment_collection.payment_sessions[0].data
        .checkout_session_id as string
      return {
        cartId,
        csId,
        orderRef: start.data.order_ref as string,
        token: start.data.access_token as string,
      }
    }

    const orderStatus = (ref: string, token: string) =>
      api.get(`/store/ac/orders/${ref}/status`, {
        ...ok,
        headers: { ...storeHeaders(), "x-ac-order-token": token },
      })

    /** A paid order: only the signed webhook completes the cart. */
    async function paidOrder(sku = "DEMO-NOTE-A5", quantity = 1) {
      const s = await startedCart(sku, quantity)
      const session = stripe.markPaid(s.csId)
      const { payload, header } = signedEvent(
        "checkout.session.completed",
        session
      )
      expect((await deliver(payload, header)).status).toBe(200)
      const [o] = await waitFor(async () => {
        const rows = await ordersForCart(container, s.cartId)
        return rows.length ? rows : null
      })
      await waitFor(
        async () =>
          (await orderStatus(s.orderRef, s.token)).data.state === "paid"
      )
      return { ...s, order_id: o.order_id as string, session }
    }

    async function createSupplierOrder(order_id: string, store = STORE_A) {
      const r = await apost(SO, { store_id: store, order_id })
      return r
    }

    const submit = (id: string, body: Record<string, unknown> = {}) =>
      apost(`${SO}/${id}/submit`, { store_id: STORE_A, ...body })

    async function reservations(key: string) {
      const r = await aget(`/admin/ac/governance/reservations?limit=100`)
      expect(r.status).toBe(200)
      return (r.data.reservations as any[]).filter(
        (x) => x.idempotency_key === key
      )
    }

    async function exceptionsOf(kind: string, store = STORE_A) {
      const r = await aget(
        `/admin/ac/exceptions?store_id=${store}&kind=${kind}&limit=100`
      )
      expect(r.status).toBe(200)
      return r.data.exceptions as any[]
    }

    async function trace(order_id: string, store = STORE_A) {
      return aget(`${SO}/orders/${order_id}/trace?store_id=${store}`)
    }

    /** Synthetic PROMPT-004 supplier rows through the modules' public methods. */
    async function seedSupplier() {
      const ref = "SUPPLIER_ACME_SIM__API_KEY"
      process.env[ref] = "fixture-only"
      const {
        status: _s,
        health: _h,
        last_attempted_sync_at: _a,
        last_successful_sync_at: _l,
        ...cfg
      } = acmeTestSupplier("https://api.acme-sim.example.test")
      const suppliers = container.resolve(SUPPLIER_MODULE) as any
      await suppliers.createSupplier({
        ...cfg,
        id: SUP,
        name: "Acme Simulation (synthetic)",
        auth: {
          method: "api_key_header",
          header: "X-Api-Key",
          secret_ref: ref,
        },
      })
      await suppliers.setStatus(SUP, "active")
      const catalogue = container.resolve(SUPPLIER_CATALOGUE_MODULE) as any
      const offers = container.resolve(SUPPLIER_OFFER_MODULE) as any
      const now = new Date()
      for (const [i, sku] of ["DEMO-MUG-STD", "DEMO-NOTE-A5"].entries()) {
        const v = await variant(sku)
        const ext = `${SUP}-V${i + 1}`
        const link = await catalogue.createSupplierProductLinks({
          supplier_id: SUP,
          external_product_id: `${SUP}-P${i + 1}`,
          product_id: v.product_id,
          variants: [{ external_variant_id: ext, variant_id: v.id }],
          content_hash: `sim-${i + 1}`,
          provenance: {},
          data: {},
          last_run_id: "ssrun_simulation",
          last_result: "applied",
          last_seen_at: now,
        })
        await catalogue.createSupplierVariantLinks({
          supplier_id: SUP,
          external_variant_id: ext,
          link_id: link.id,
          external_product_id: `${SUP}-P${i + 1}`,
          product_id: v.product_id,
          variant_id: v.id,
          sku,
        })
        await offers.createSupplierOffers({
          supplier_id: SUP,
          external_variant_id: ext,
          variant_id: v.id,
          product_id: v.product_id,
          stock_state: "in_stock",
          stock_quantity: 50,
          stock_observed_at: now,
          cost_currency: "EUR",
          cost_amount_minor: "700",
          cost_includes_vat: true,
          cost_status: "valid",
          cost_observed_at: now,
          cost_baseline_currency: "EUR",
          cost_baseline_amount_minor: "700",
        })
      }
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      STORE_A = seed.sales_channel_id
      const email = "simulation-admin@example.test"
      const user = await container.resolve(Modules.USER).createUsers({ email })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [{ provider: "emailpass", entity_id: email }],
          app_metadata: { user_id: user.id },
        })
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: user.id,
              actor_type: "user",
              auth_identity_id: identity.id,
              app_metadata: { user_id: user.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
      // A second admin user decides approvals (four eyes: the requester
      // cannot approve their own request).
      const email2 = "simulation-approver@example.test"
      const user2 = await container
        .resolve(Modules.USER)
        .createUsers({ email: email2 })
      const identity2 = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [{ provider: "emailpass", entity_id: email2 }],
          app_metadata: { user_id: user2.id },
        })
      approver = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: user2.id,
              actor_type: "user",
              auth_identity_id: identity2.id,
              app_metadata: { user_id: user2.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "simulation agent key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      await seedSupplier()
    })

    afterEach(async () => {
      // A failed pause test must never leave supplier orders paused.
      await apost("/admin/ac/governance/pauses/lift", {
        scope: "supplier_orders",
        reason: "simulation_cleanup",
      })
      connector().setDefaultScenario("accept")
    })

    it("binds the real ports: governance module, exception module, Medusa sources, default simulation registry", async () => {
      const port = resolveGovernance(container)
      expect(port).not.toBe(DenyAllGovernance)
      expect(port).toBe(container.resolve(GOVERNANCE_PORT_KEY))
      expect(port.constructor.name).toMatch(/Governance/)
      expect(container.resolve(EXCEPTION_PORT_KEY)).toBeTruthy()
      for (const k of [ORDER_FACTS_KEY, ROUTING_OFFERS_KEY])
        expect(container.hasRegistration(k)).toBe(false)
      expect(resolveConnectors(container).forSupplier(SUP)).toBe(connector())
      expect(connector().kind).toBe("simulation")
    })

    describe("phase A scenario (owner prompt 26)", () => {
      // Shared through the ordered steps.
      let paid: Awaited<ReturnType<typeof paidOrder>>
      let so: any
      let shipmentId = ""
      let capturedMinor = 0

      scenarioTest(
        "A-01..A-13 run in order (one test, steps recorded separately)",
        scenario,
        [
          [
            "A-01",
            async (ev) => {
              const s = await startedCart("DEMO-MUG-STD", 2)
              const cs = stripe.mustGet(s.csId)
              expect(cs.amount_total).toBe(3085)
              expect(cs.currency).toBe("eur")
              // A browser redirect is no evidence: before the webhook it is pending.
              expect((await orderStatus(s.orderRef, s.token)).data).toEqual({
                state: "pending",
              })
              expect(await ordersForCart(container, s.cartId)).toHaveLength(0)
              ev(
                `cart ${s.cartId}, fixture checkout session amount 3085 eur, state pending, no order yet`
              )
              const session = stripe.markPaid(s.csId)
              const { payload, header } = signedEvent(
                "checkout.session.completed",
                session
              )
              expect((await deliver(payload, header)).status).toBe(200)
              const [o] = await waitFor(async () => {
                const rows = await ordersForCart(container, s.cartId)
                return rows.length ? rows : null
              })
              paid = { ...s, order_id: o.order_id, session }
              ev(
                `signed checkout.session.completed created order ${o.order_id}`
              )
            },
          ],

          [
            "A-02",
            async (ev) => {
              await waitFor(
                async () =>
                  (await orderStatus(paid.orderRef, paid.token)).data.state ===
                  "paid"
              )
              const { data } = await query().graph({
                entity: "order",
                fields: [
                  "id",
                  "sales_channel_id",
                  "currency_code",
                  "total",
                  "payment_collections.payments.provider_id",
                  "payment_collections.payments.captured_at",
                  "payment_collections.payments.captures.amount",
                ],
                filters: { id: paid.order_id },
              })
              const o = data[0]
              expect(o.sales_channel_id).toBe(STORE_A)
              const payments = o.payment_collections.flatMap(
                (c: any) => c.payments
              )
              expect(payments).toHaveLength(1)
              expect(payments[0].provider_id).toBe(
                "pp_stripe-checkout_stripe-checkout"
              )
              expect(payments[0].captured_at).toBeTruthy()
              capturedMinor = payments[0].captures
                .map((c: any) => majorToMinor(c.amount, "eur")!)
                .reduce((a: number, b: number) => a + b, 0)
              expect(capturedMinor).toBe(majorToMinor(o.total, "eur"))
              ev(
                `order ${paid.order_id}: one captured payment of our Stripe provider, ${capturedMinor} eur minor = order total; status route says paid`
              )
            },
          ],

          [
            "A-03",
            async (ev) => {
              const r = await createSupplierOrder(paid.order_id)
              expect(r.status).toBe(201)
              expect(r.data.supplier_orders).toHaveLength(1)
              so = r.data.supplier_orders[0]
              expect(so).toMatchObject({
                order_id: paid.order_id,
                store_id: STORE_A,
                status: "draft",
                connector_kind: "simulation",
              })
              ev(
                `payment precondition passed (Medusa facts, app container); supplier order ${so.id} draft`
              )
            },
          ],

          [
            "A-04",
            async (ev) => {
              const read = await aget(`${SO}/${so.id}?store_id=${STORE_A}`)
              expect(read.status).toBe(200)
              const full = read.data.supplier_order
              expect(full.supplier_id).toBe(SUP)
              expect(full.items).toEqual([
                expect.objectContaining({
                  supplier_variant_ref: `${SUP}-V1`,
                  quantity: 2,
                  expected_cost_minor: 1400,
                }),
              ])
              expect(full.expected_cost_minor).toBe(1400)
              ev(
                `routed to ${SUP}: 1 item, ref ${SUP}-V1, quantity 2, expected cost 1400 eur minor (700 x 2)`
              )
            },
          ],

          [
            "A-05",
            async (ev) => {
              const r = await submit(so.id)
              expect(r.status).toBe(200)
              expect(r.data).toMatchObject({
                outcome: "accepted",
                attempt: 1,
                supplier_order: { status: "accepted" },
              })
              expect(connector().sendCount(so.idempotency_key)).toBe(1)
              ev(
                `real governance allowed supplier_order.submit (simulation, level 4, simulation budget); simulated supplier accepted; sends for ${so.idempotency_key}: 1`
              )
            },
          ],

          [
            "A-06",
            async (ev) => {
              const t = (await trace(paid.order_id)).data.trace
                .supplier_orders[0]
              expect(t.status).toBe("accepted")
              expect(t.confirmed_cost_minor).toBe(1400)
              expect(t.external_order_ref).toMatch(/^sim-/)
              expect(t.submissions).toEqual([
                expect.objectContaining({ attempt: 1, state: "accepted" }),
              ])
              expect(t.authorizations).toEqual([
                expect.objectContaining({
                  decision: "allow",
                  governance_key: `so:${so.id}:attempt:1`,
                }),
              ])
              const [res] = await reservations(`so:${so.id}:attempt:1`)
              expect(res).toMatchObject({ state: "confirmed" })
              expect(Number(res.amount_minor)).toBe(1400)
              ev(
                `submission 1 accepted, confirmed cost 1400, external ref ${t.external_order_ref}; governance reservation ${res.id} confirmed at 1400`
              )
            },
          ],

          [
            "A-07",
            async (ev) => {
              const r = await apost(`${SO}/${so.id}/sync`, {
                store_id: STORE_A,
              })
              expect(r.status).toBe(200)
              expect(r.data.supplier_order.status).toBe("shipped")
              const again = await apost(`${SO}/${so.id}/sync`, {
                store_id: STORE_A,
              })
              expect(again.data.shipments_recorded).toEqual([])
              ev(
                `sync recorded 1 shipment, supplier order shipped; a second sync recorded nothing`
              )
            },
          ],

          [
            "A-08",
            async (ev) => {
              const t = (await trace(paid.order_id)).data.trace
                .supplier_orders[0]
              expect(t.shipments).toHaveLength(1)
              const sh = t.shipments[0]
              expect(sh).toMatchObject({
                carrier_code: "simulation",
                status: "in_transit",
                source: "supplier",
                connector_kind: "simulation",
              })
              expect(sh.tracking_number).toMatch(/^SIM[0-9A-F]{12}$/)
              shipmentId = sh.id
              ev(
                `shipment ${sh.id} in_transit, tracking ${sh.tracking_number} (simulated carrier), traceable order -> line -> supplier order -> submission -> shipment`
              )
            },
          ],

          [
            "A-09",
            async (ev) => {
              const svc = container.resolve(AC_NOTIFICATIONS_MODULE) as any
              const row = await waitFor(async () => {
                const [d] = await svc.listNotificationDispatches({
                  subject_id: paid.order_id,
                  template: "order-confirmation",
                })
                return d?.status === "sent" ? d : null
              })
              expect(row.attempts).toBe(1)
              const all = await svc.listNotificationDispatches({
                subject_id: paid.order_id,
              })
              expect(all).toHaveLength(1)
              ev(
                `order-confirmation dispatch ${row.id} sent once through the memory transport; fulfilment notifications (shipped, delivered) are wave 2 (contract 4.8) and not on the base`
              )
            },
          ],

          [
            "A-10",
            async (ev) => {
              const path = `${SO}/${so.id}/shipments/${shipmentId}/status`
              expect(
                (
                  await apost(path, {
                    store_id: STORE_A,
                    status: "out_for_delivery",
                  })
                ).status
              ).toBe(200)
              const done = await apost(path, {
                store_id: STORE_A,
                status: "delivered",
              })
              expect(done.data).toMatchObject({
                applied: true,
                shipment: { status: "delivered" },
              })
              const read = await aget(`${SO}/${so.id}?store_id=${STORE_A}`)
              expect(read.data.supplier_order.status).toBe("delivered")
              ev(
                `admin carrier updates out_for_delivery -> delivered; supplier order delivered`
              )
            },
          ],

          [
            "A-11",
            async (ev) => {
              const c = await paidOrder()
              const draft = await createSupplierOrder(c.order_id)
              expect(draft.status).toBe(201)
              const cso = draft.data.supplier_orders[0]
              // Medusa's own admin cancel tries to refund captured payments;
              // our Stripe provider refuses automated refunds.
              const cancel = await apost(
                `/admin/orders/${c.order_id}/cancel`,
                {}
              )
              const { data } = await query().graph({
                entity: "order",
                fields: [
                  "status",
                  "payment_collections.status",
                  "payment_collections.payments.captures.amount",
                  "payment_collections.payments.refunds.amount",
                ],
                filters: { id: c.order_id },
              })
              const pays = data[0].payment_collections.flatMap(
                (pc: any) => pc.payments
              )
              const refunds = pays.flatMap((x: any) => x.refunds ?? [])
              const captures = pays.flatMap((x: any) => x.captures ?? [])
              ev(
                `admin cancel of paid order ${c.order_id}: HTTP ${cancel.status}, order status ${data[0].status}, captures ${captures.length}, refunds ${refunds.length}`
              )
              if (data[0].status !== "canceled") {
                // The state after a manual refund and cancel by the operator,
                // set through Medusa's order module (synthetic, labelled).
                await container.resolve(Modules.ORDER).cancel(c.order_id)
                ev(
                  `order cancelled through the order module (synthetic operator step)`
                )
              }
              const s = await submit(cso.id)
              expect([s.status, s.data.code]).toEqual([
                409,
                "payment_not_verified",
              ])
              expect(s.data.reason).toBe("order_cancelled")
              expect(connector().sendCount(cso.idempotency_key)).toBe(0)
              expect(await reservations(`so:${cso.id}:attempt:1`)).toEqual([])
              const again = await createSupplierOrder(c.order_id)
              expect([again.status, again.data.reason]).toEqual([
                409,
                "order_cancelled",
              ])
              ev(
                `after cancel: submit of ${cso.id} and a new create refused 409 order_cancelled, nothing sent, no reservation (see FINDING F-01 for the refund gap)`
              )
            },
          ],

          [
            "A-12",
            async (ev) => {
              // A Stripe TEST refund through the real refund route, the real
              // governance module and the real Stripe refund executor, which
              // talks to the Stripe FIXTURE (stand-in, labelled).
              // refund.execute is level 0 (disabled) by default and has no
              // simulation level, so this test store opts in at level 3
              // (continue with a valid approval) like an operator would.
              const lvl = await apost("/admin/ac/governance/autonomy", {
                action: "refund.execute",
                store_id: STORE_A,
                level: 3,
                decision_ref: "D-020",
              })
              expect(lvl.status).toBe(201)
              const c = await paidOrder()
              const { data } = await query().graph({
                entity: "order",
                fields: ["total"],
                filters: { id: c.order_id },
              })
              const captured = majorToMinor(data[0].total, "eur")!
              const amount = Math.floor(captured / 2)
              const created = await apost(PP_REFUNDS, {
                store_id: STORE_A,
                order_id: c.order_id,
                amount_minor: amount,
                currency: "eur",
                reason_code: "goodwill",
                idempotency_key: `sim-a12-${c.order_id}`,
              })
              ev(
                `refund request created: HTTP ${created.status}, status ${created.data.refund?.status}, ${amount} of ${captured} eur minor`
              )
              expect(created.status).toBe(201)
              const id = created.data.refund.id
              let ex = await apost(`${PP_REFUNDS}/${id}/execute`, {
                store_id: STORE_A,
              })
              ev(
                `execute without approval: HTTP ${ex.status} ${JSON.stringify(ex.data).slice(0, 300)}, fixture refunds ${stripe.refunds.size}`
              )
              if (ex.status === 403 && ex.data.code === "approval_required") {
                // Real governance asks for a human decision on a refund; a
                // second admin approves, then the same refund executes.
                const aid = ex.data.approval_request_id
                expect(aid).toBeTruthy()
                expect(stripe.refunds.size).toBe(0)
                const dec = await apost(
                  `/admin/ac/governance/approvals/${aid}/decide`,
                  {
                    store_id: STORE_A,
                    decision: "approved",
                    reason_code: "within_policy",
                  },
                  approver
                )
                ev(`second admin approved ${aid}: HTTP ${dec.status}`)
                expect(dec.status).toBe(200)
                ex = await apost(`${PP_REFUNDS}/${id}/execute`, {
                  store_id: STORE_A,
                  approval_id: aid,
                })
              }
              ev(
                `execute: HTTP ${ex.status}, refund status ${ex.data.refund?.status}, fixture refunds ${stripe.refunds.size}`
              )
              expect(ex.status).toBe(200)
              expect(ex.data.refund.status).toBe("succeeded")
              expect(stripe.refunds.size).toBe(1)
              const [fx] = [...stripe.refunds.values()]
              expect(fx.amount).toBe(amount)
              const path = `/admin/ac/finance/entries?store_id=${STORE_A}&order_id=${c.order_id}`
              let entries = await aget(path)
              for (let i = 0; i < 40 && entries.data.count < 2; i++) {
                await new Promise((r) => setTimeout(r, 250))
                entries = await aget(path)
              }
              const refundEntries = (entries.data.entries as any[]).filter(
                (e) => e.kind === "customer_refund_ref"
              )
              expect(refundEntries.map((e) => Number(e.amount_minor))).toEqual([
                -amount,
              ])
              const run = await apost("/admin/ac/finance/reconciliations", {
                store_id: STORE_A,
                from: FROM,
                to: TO,
                order_ids: [c.order_id],
              })
              const mine = (run.data.discrepancies as any[]).filter(
                (d) => d.order_id === c.order_id
              )
              ev(
                `ledger customer_refund_ref ${-amount} written; recon-v1 discrepancies for the order: ${mine.map((d) => d.code).join(",") || "none"}`
              )
              expect(mine).toEqual([])
            },
          ],

          [
            "A-13",
            async (ev) => {
              // Since AG-009-02c the ledger producers (subscribers) write the
              // capture and supplier-cost references; the simulation writes
              // none and waits for them (F-03 fixed on this base).
              const path = `/admin/ac/finance/entries?store_id=${STORE_A}&order_id=${paid.order_id}`
              let entries = await aget(path)
              for (let i = 0; i < 40 && entries.data.count < 2; i++) {
                await new Promise((r) => setTimeout(r, 250))
                entries = await aget(path)
              }
              findings["F-03"].reproduced = entries.data.count === 0
              ev(
                `ledger entries written by the producers for the paid, supplier-accepted order: ${entries.data.count}`
              )
              expect(entries.data.count).toBe(2)
              const byKind = new Map(
                (entries.data.entries as any[]).map((e) => [e.kind, e])
              )
              const capture = byKind.get("customer_capture_ref")
              expect(capture).toMatchObject({
                amount_minor: capturedMinor,
                currency: "eur",
                status: "confirmed",
                recorded_by: "ac_ledger_producer",
                source_ref: expect.stringMatching(/^capt_/),
                idempotency_key: `${STORE_A}:customer_capture_ref:${capture.source_ref}:v1`,
              })
              expect(["medusa", "stripe_test"]).toContain(capture.source)
              expect(byKind.get("supplier_cost")).toMatchObject({
                supplier_order_id: so.id,
                amount_minor: -1400,
                currency: "eur",
                status: "confirmed",
                recorded_by: "ac_ledger_producer",
                source_ref: so.id,
                idempotency_key: `${STORE_A}:supplier_cost:${so.id}:v1`,
              })
              const run = await apost("/admin/ac/finance/reconciliations", {
                store_id: STORE_A,
                from: FROM,
                to: TO,
                order_ids: [paid.order_id],
              })
              expect(run.status).toBe(201)
              const mine = (run.data.discrepancies as any[]).filter(
                (d) => d.order_id === paid.order_id
              )
              expect(mine).toEqual([])
              const others = (run.data.discrepancies as any[]).map(
                (d) => `${d.code}`
              )
              const csv = await aget(
                `/admin/ac/finance/entries.csv?store_id=${STORE_A}&from=${FROM}&to=${TO}`
              )
              expect(csv.status).toBe(200)
              expect(String(csv.data)).toContain(
                `,supplier_cost,-1400,eur,confirmed,simulation,${so.id},${STORE_A}:supplier_cost:${so.id}:v1,`
              )
              expect(String(csv.data)).not.toContain(TEST_EMAIL)
              ev(
                `ledger (producers): capture ref +${capturedMinor}, simulated supplier cost -1400; recon-v1 run ${run.data.run.id}: 0 discrepancies for ${paid.order_id}`
              )
              ev(
                `other orders of the store in the run: ${others.length} discrepancies (${[...new Set(others)].join(", ") || "none"}), expected because no producer writes their capture references`
              )
              ev(
                `supplier-cost check of recon-v1 is not run on this base (no accepted-supplier-order source wired into reconciliation)`
              )
            },
          ],
        ]
      )
    })

    describe("phase A adversarial set (owner prompt 26 and 121)", () => {
      step(adversarial, "X-01", async (ev) => {
        const s = await startedCart("DEMO-NOTE-A5", 1)
        const session = stripe.markPaid(s.csId)
        const done = signedEvent("checkout.session.completed", session)
        const asyncOk = signedEvent(
          "checkout.session.async_payment_succeeded",
          session
        )
        const results = await Promise.all([
          ...Array.from({ length: 5 }, () =>
            deliver(done.payload, done.header)
          ),
          deliver(asyncOk.payload, asyncOk.header),
          deliver(asyncOk.payload, asyncOk.header),
        ])
        expect(results.every((r) => r.status === 200)).toBe(true)
        await waitFor(
          async () =>
            (await orderStatus(s.orderRef, s.token)).data.state === "paid"
        )
        await new Promise((r) => setTimeout(r, 1500))
        const orders = await ordersForCart(container, s.cartId)
        expect(orders).toHaveLength(1)
        const late = await deliver(done.payload, done.header)
        expect(late.data.duplicate).toBe(true)
        const order_id = orders[0].order_id
        const creates = await Promise.all(
          Array.from({ length: 5 }, () => createSupplierOrder(order_id))
        )
        const ids = new Set(
          creates
            .filter((r) => r.status < 300)
            .flatMap((r) => r.data.supplier_orders.map((x: any) => x.id))
        )
        expect(ids.size).toBe(1)
        for (const r of creates) expect([200, 201, 409]).toContain(r.status)
        const list = await aget(
          `${SO}?store_id=${STORE_A}&order_id=${order_id}`
        )
        expect(list.data.count).toBe(1)
        ev(
          `7 concurrent signed deliveries + 1 late redelivery: 1 order (${order_id}); 5 concurrent supplier-order creates: 1 supplier order; statuses ${creates
            .map((r) => r.status)
            .sort()
            .join(",")}`
        )
      })

      step(adversarial, "X-02", async (ev) => {
        const p = await paidOrder()
        const s = (await createSupplierOrder(p.order_id)).data
          .supplier_orders[0]
        const results = await Promise.all(
          Array.from({ length: 20 }, () => submit(s.id))
        )
        const statuses = results.map((r) => r.status)
        expect(statuses.filter((x) => x === 200)).toHaveLength(1)
        for (const r of results.filter((x) => x.status !== 200)) {
          expect(r.status).toBe(409)
          expect(["claim_conflict", "invalid_state"]).toContain(r.data.code)
        }
        expect(connector().sendCount(s.idempotency_key)).toBe(1)
        const t = (await trace(p.order_id)).data.trace.supplier_orders[0]
        expect(t.submissions).toHaveLength(1)
        expect(t.authorizations).toHaveLength(1)
        const all = (
          await aget(`/admin/ac/governance/reservations?limit=100`)
        ).data.reservations.filter((x: any) =>
          String(x.idempotency_key).startsWith(`so:${s.id}:`)
        )
        expect(all).toHaveLength(1)
        expect(all[0].state).toBe("confirmed")
        ev(
          `20 parallel submits: 1 x 200, 19 x 409 (${[...new Set(results.filter((r) => r.status === 409).map((r) => r.data.code))].join("/")}); 1 send, 1 submission, 1 authorization, 1 reservation (confirmed)`
        )
      })

      step(adversarial, "X-03", async (ev) => {
        const p = await paidOrder()
        const s = (await createSupplierOrder(p.order_id)).data
          .supplier_orders[0]
        connector().script(s.id, "timeout_before_send")
        const first = await submit(s.id)
        expect(first.status).toBeGreaterThanOrEqual(200)
        const after1 = (await aget(`${SO}/${s.id}?store_id=${STORE_A}`)).data
          .supplier_order
        expect(after1.status).toBe("submission_pending")
        expect(connector().sendCount(s.idempotency_key)).toBe(0)
        const [r1] = await reservations(`so:${s.id}:attempt:1`)
        expect(r1.state).toBe("released")
        connector().script(s.id, "accept")
        // Bounded retry with backoff (RETRY_BACKOFF_BASE_S = 30): an
        // immediate retry is refused, so nothing can loop.
        const early = await submit(s.id)
        expect([early.status, early.data.code]).toEqual([409, "retry_backoff"])
        expect(await reservations(`so:${s.id}:attempt:2`)).toEqual([])
        await new Promise((r) => setTimeout(r, 31_000))
        const second = await submit(s.id)
        expect(second.data).toMatchObject({
          outcome: "accepted",
          attempt: 2,
          supplier_order: { status: "accepted" },
        })
        const [r2] = await reservations(`so:${s.id}:attempt:2`)
        expect(r2.state).toBe("confirmed")
        expect(connector().sendCount(s.idempotency_key)).toBe(1)
        const t = (await trace(p.order_id)).data.trace.supplier_orders[0]
        expect(
          t.submissions.map((x: any) => [x.attempt, x.state]).sort()
        ).toEqual([
          [1, "not_sent"],
          [2, "accepted"],
        ])
        ev(
          `immediate retry 409 retry_backoff, after 31 s: attempt 1 timeout before send -> not_sent (HTTP ${first.status}, outcome ${first.data.outcome ?? first.data.code}), reservation released; attempt 2 accepted, reservation confirmed; supplier key ${s.idempotency_key} sent once`
        )
      })

      step(adversarial, "X-04", async (ev) => {
        const p = await paidOrder()
        const s = (await createSupplierOrder(p.order_id)).data
          .supplier_orders[0]
        connector().script(s.id, "timeout_after_accept")
        const r = await submit(s.id)
        expect(r.data).toMatchObject({
          outcome: "uncertain",
          supplier_order: { status: "submission_uncertain" },
        })
        const [res] = await reservations(`so:${s.id}:attempt:1`)
        expect(res.state).toBe("uncertain")
        const again = await submit(s.id)
        expect([again.status, again.data.code]).toEqual([409, "invalid_state"])
        expect(connector().sendCount(s.idempotency_key)).toBe(1)
        const rec = await apost(`${SO}/${s.id}/reconcile`, {
          store_id: STORE_A,
        })
        expect(rec.data).toMatchObject({
          result: "found",
          supplier_order: { status: "accepted" },
        })
        // Contract 6.1: uncertain counts as spent until an admin resolves
        // it; governance refuses confirm(succeeded) on an uncertain
        // reservation (confirm_conflict), so it stays uncertain.
        const [res2] = await reservations(`so:${s.id}:attempt:1`)
        findings["F-02"].reproduced = res2.state === "uncertain"
        expect(res2.state).toBe("uncertain")
        const resolved = await apost(
          `/admin/ac/governance/reservations/${res2.id}/resolve`,
          {
            state: "confirmed",
            amount_minor: rec.data.supplier_order.confirmed_cost_minor,
            store_id: STORE_A,
          }
        )
        expect(resolved.status).toBe(200)
        const [res3] = await reservations(`so:${s.id}:attempt:1`)
        expect(res3.state).toBe("confirmed")
        expect(connector().sendCount(s.idempotency_key)).toBe(1)
        ev(
          `timeout after accept -> submission_uncertain, reservation uncertain; resubmit 409 invalid_state; reconcile found by key -> accepted; reservation stays uncertain until an admin resolves it (resolved -> confirmed); sends 1`
        )
      })

      step(adversarial, "X-05", async (ev) => {
        const lvl = await apost("/admin/ac/governance/autonomy", {
          action: "refund.execute",
          store_id: STORE_A,
          level: 3,
          decision_ref: "D-020",
        })
        expect(lvl.status).toBe(201)
        const refundsBefore = stripe.refunds.size
        const p = await paidOrder()
        const { data } = await query().graph({
          entity: "order",
          fields: ["total"],
          filters: { id: p.order_id },
        })
        const captured = majorToMinor(data[0].total, "eur")!
        const req = (amount: number, key: string) =>
          apost(PP_REFUNDS, {
            store_id: STORE_A,
            order_id: p.order_id,
            amount_minor: amount,
            currency: "eur",
            reason_code: "goodwill",
            idempotency_key: key,
          })
        const first = await req(captured - 100, `sim-x05-a-${p.order_id}`)
        expect(first.status).toBe(201)
        const over = await req(101, `sim-x05-b-${p.order_id}`)
        expect([over.status, over.data.code]).toEqual([
          409,
          "refund_exceeds_captured",
        ])
        const repeat = await req(captured - 100, `sim-x05-a-${p.order_id}`)
        expect([repeat.status, repeat.data.refund.id]).toEqual([
          200,
          first.data.refund.id,
        ])
        // Six concurrent requests of 60 against the 100 that is left: the
        // committed amounts never exceed the captured money.
        const race = await Promise.all(
          Array.from({ length: 6 }, (_, i) =>
            req(60, `sim-x05-race-${i}-${p.order_id}`)
          )
        )
        const accepted = race.filter((r) => r.status === 201)
        ev(
          `captured ${captured}; ${captured - 100} requested; over by 1: 409 refund_exceeds_captured; repeat of the same key: 200 same refund; 6 concurrent 60 requests: ${accepted.length} accepted, statuses ${race.map((r) => r.status).join(",")}`
        )
        expect(accepted).toHaveLength(1)
        for (const r of race.filter((r) => r.status !== 201))
          expect([r.status, r.data.code]).toEqual([
            409,
            "refund_exceeds_captured",
          ])
        const list = await aget(
          `${PP_REFUNDS}?store_id=${STORE_A}&order_id=${p.order_id}`
        )
        const committed = (list.data.refunds as any[]).reduce(
          (n, r) => n + Number(r.amount_minor),
          0
        )
        expect(committed).toBeLessThanOrEqual(captured)
        expect(stripe.refunds.size).toBe(refundsBefore)
      })

      step(adversarial, "X-06", async (ev) => {
        const p = await paidOrder()
        const s = (await createSupplierOrder(p.order_id)).data
          .supplier_orders[0]
        expect((await submit(s.id)).data.outcome).toBe("accepted")
        const before = JSON.stringify(
          (await trace(p.order_id)).data.trace.supplier_orders[0]
        )
        const tries = [
          await submit(s.id),
          await apost(`${SO}/${s.id}/reconcile`, { store_id: STORE_A }),
          await apost(`${SO}/${s.id}/reset`, { store_id: STORE_A }),
        ]
        for (const r of tries)
          expect([r.status, r.data.code]).toEqual([409, "invalid_state"])
        await apost(`${SO}/${s.id}/sync`, { store_id: STORE_A })
        const t = (await trace(p.order_id)).data.trace.supplier_orders[0]
        const path = `${SO}/${s.id}/shipments/${t.shipments[0].id}/status`
        const back = await apost(path, { store_id: STORE_A, status: "pending" })
        expect([back.status, back.data.code]).toEqual([
          409,
          "invalid_transition",
        ])
        const skip = await apost(path, {
          store_id: STORE_A,
          status: "delivered",
        })
        expect([skip.status, skip.data.code]).toEqual([
          409,
          "invalid_transition",
        ])
        for (const status of ["out_for_delivery", "delivered"])
          expect(
            (await apost(path, { store_id: STORE_A, status })).status
          ).toBe(200)
        const fromTerminal = await apost(path, {
          store_id: STORE_A,
          status: "in_transit",
        })
        expect(fromTerminal.status).toBe(409)
        expect(connector().sendCount(s.idempotency_key)).toBe(1)
        expect(before).toContain('"accepted"')
        ev(
          `resubmit, reconcile and reset of an accepted order: 409 invalid_state; shipment in_transit -> pending, in_transit -> delivered (skipping out_for_delivery) and delivered -> in_transit: 409; still 1 send`
        )
      })

      step(adversarial, "X-07", async (ev) => {
        const p = await paidOrder()
        const s = (await createSupplierOrder(p.order_id)).data
          .supplier_orders[0]
        await submit(s.id)
        const forB = (path: string) => aget(path)
        expect((await forB(`${SO}/${s.id}?store_id=${STORE_B}`)).status).toBe(
          404
        )
        expect((await forB(`${SO}?store_id=${STORE_B}`)).data.count).toBe(0)
        expect((await trace(p.order_id, STORE_B)).status).toBe(404)
        for (const path of ["submit", "reconcile", "reset", "sync"])
          expect(
            (await apost(`${SO}/${s.id}/${path}`, { store_id: STORE_B })).status
          ).toBe(404)
        expect((await createSupplierOrder(p.order_id, STORE_B)).status).toBe(
          404
        )
        // A blocked routing in store A (no supplier offers this variant) opens
        // a real exception there, which store B must not see.
        const blocked = await paidOrder("DEMO-NOTE-A6", 1)
        expect((await createSupplierOrder(blocked.order_id)).data.code).toBe(
          "routing_blocked"
        )
        const [anyA] = (await exceptionsOf("no_eligible_supplier")).filter(
          (e) => e.order_id === blocked.order_id
        )
        expect(anyA).toBeTruthy()
        expect(
          (await aget(`/admin/ac/exceptions/${anyA.id}?store_id=${STORE_B}`))
            .status
        ).toBe(404)
        expect(
          (await exceptionsOf("no_eligible_supplier", STORE_B)).length
        ).toBe(0)
        expect(
          (
            await apost(`/admin/ac/exceptions/${anyA.id}/resolve`, {
              store_id: STORE_B,
              note_code: "investigated",
            })
          ).status
        ).toBe(404)
        expect(
          (await aget(`/admin/ac/exceptions/${anyA.id}?store_id=${STORE_A}`))
            .data.exception.status
        ).toBe("open")
        const entriesB = await aget(
          `/admin/ac/finance/entries?store_id=${STORE_B}&order_id=${p.order_id}`
        )
        expect(entriesB.data.count).toBe(0)
        const recB = await apost("/admin/ac/finance/reconciliations", {
          store_id: STORE_B,
          from: FROM,
          to: TO,
          order_ids: [p.order_id],
        })
        expect(recB.status).toBe(404)
        expect(
          (
            await aget(
              `/admin/ac/governance/reservations?store_id=${STORE_B}&limit=100`
            )
          ).data.reservations
        ).toEqual([])
        // Store A's order is unchanged by store B. Since AG-009-04 order
        // operations may move it on by itself (shipment sync), so it is
        // accepted or later, never reset or cancelled.
        expect(["accepted", "shipped", "delivered"]).toContain(
          (await aget(`${SO}/${s.id}?store_id=${STORE_A}`)).data.supplier_order
            .status
        )
        ev(
          `store B scope on store A ids: supplier order read/submit/reconcile/reset/sync/create 404, trace 404, list empty, exception read/resolve 404 and list empty (store A exception stays open), ledger empty, reconciliation 404, reservations empty; store A order unchanged`
        )
      })

      step(adversarial, "X-08", async (ev) => {
        // Pause first: since AG-009-04 order operations may submit a new
        // order's supplier order by itself, which would race the pause.
        const pause = await apost("/admin/ac/governance/pauses", {
          scope: "supplier_orders",
          reason: "simulation_incident",
        })
        expect(pause.status).toBe(201)
        const p = await paidOrder()
        const s = (await createSupplierOrder(p.order_id)).data
          .supplier_orders[0]
        expect(
          (
            await apost(
              "/admin/ac/governance/pauses/lift",
              { scope: "supplier_orders", reason: "agent_tries" },
              apiKey
            )
          ).status
        ).toBe(403)
        // Since AG-009-04 order operations submit a new supplier order by
        // themselves (woken by its events; driven here through the advance
        // route as well). Under the pause that submission is the one that is
        // denied, so wait for it instead of racing it with a manual submit.
        const statusOf = async () =>
          (await aget(`${SO}/${s.id}?store_id=${STORE_A}`)).data.supplier_order
            .status
        let status = await statusOf()
        for (let i = 0; i < 80 && status !== "blocked_by_policy"; i++) {
          await apost(`/admin/ac/order-ops/${p.order_id}/advance`, {
            store_id: STORE_A,
          })
          await new Promise((r) => setTimeout(r, 250))
          status = await statusOf()
        }
        expect(status).toBe("blocked_by_policy")
        expect(connector().sendCount(s.idempotency_key)).toBe(0)
        const ex = (await exceptionsOf("governance_denied")).filter(
          (e) => e.subject_id === s.id
        )
        expect(ex).toHaveLength(1)
        // A manual submit of the blocked order is refused until an admin
        // resets it (supplier-order claim rule, 409 blocked_by_policy).
        const r = await submit(s.id)
        expect([r.status, r.data.code]).toEqual([409, "blocked_by_policy"])
        expect(connector().sendCount(s.idempotency_key)).toBe(0)
        const lift = await apost("/admin/ac/governance/pauses/lift", {
          scope: "supplier_orders",
          reason: "simulation_resolved",
        })
        expect(lift.status).toBeLessThan(300)
        expect(
          (await apost(`${SO}/${s.id}/reset`, { store_id: STORE_A })).data
            .supplier_order.status
        ).toBe("draft")
        const ok2 = await submit(s.id)
        expect(ok2.data).toMatchObject({ outcome: "accepted", attempt: 2 })
        expect(connector().sendCount(s.idempotency_key)).toBe(1)
        ev(
          `pause supplier_orders: the order-operations submission is denied (paused) -> blocked_by_policy, 1 governance_denied exception ${ex[0].id}, nothing sent; a manual submit answers 409 blocked_by_policy; API key cannot lift (403); admin lift + reset -> attempt 2 accepted`
        )
      })

      step(adversarial, "X-09", async (ev) => {
        const p = await paidOrder()
        const created = await createSupplierOrder(p.order_id)
        const s = created.data.supplier_orders[0]
        // Since AG-009-04 order operations may submit the order by itself.
        // Wait until that has settled (send count and reservations unchanged
        // for 1 s), then the API key's calls must change neither.
        const snapshot = async () => ({
          sent: connector().sendCount(s.idempotency_key),
          reserved: (await reservations(`so:${s.id}:attempt:1`)).length,
          status: (await aget(`${SO}/${s.id}?store_id=${STORE_A}`)).data
            .supplier_order.status,
        })
        let settled = await snapshot()
        for (let stable = 0, i = 0; stable < 4 && i < 60; i++) {
          await new Promise((r) => setTimeout(r, 250))
          const next = await snapshot()
          stable =
            JSON.stringify(next) === JSON.stringify(settled) ? stable + 1 : 0
          settled = next
        }
        const calls: [string, unknown][] = [
          [SO, { store_id: STORE_A, order_id: p.order_id }],
          [`${SO}/${s.id}/submit`, { store_id: STORE_A }],
          [`${SO}/${s.id}/reconcile`, { store_id: STORE_A }],
          [`${SO}/${s.id}/reset`, { store_id: STORE_A }],
          [
            "/admin/ac/governance/pauses",
            { scope: "global", reason: "agent_pause" },
          ],
          [
            "/admin/ac/finance/reconciliations",
            { store_id: STORE_A, from: FROM, to: TO },
          ],
        ]
        for (const [path, body] of calls) {
          const r = await apost(path, body, apiKey)
          expect([path, r.status]).toEqual([path, 403])
        }
        const after = await snapshot()
        expect(after.sent).toBe(settled.sent)
        expect(after.reserved).toBe(settled.reserved)
        expect((await aget(`${SO}?store_id=${STORE_A}`, apiKey)).status).toBe(
          200
        )
        ev(
          `${calls.length} decision routes refused a secret API key with 403; the key's calls sent nothing and reserved nothing (before/after: ${settled.sent} sends, ${settled.reserved} reservations, from order operations' own submission); reads still open to the key`
        )
      })

      step(adversarial, "X-10", async (ev) => {
        const offers = container.resolve(SUPPLIER_OFFER_MODULE) as any
        const [offer] = await offers.listSupplierOffers({
          supplier_id: SUP,
          external_variant_id: `${SUP}-V2`,
        })
        const cases: [Record<string, unknown>, string][] = [
          [{ stock_observed_at: new Date("2020-01-01") }, "stock_stale"],
          [{ cost_status: "missing", cost_amount_minor: null }, "cost_unknown"],
          [{ cost_currency: "USD" }, "cost_currency_mismatch"],
        ]
        const seen: string[] = []
        try {
          for (const [patch, code] of cases) {
            await offers.updateSupplierOffers({ id: offer.id, ...patch })
            const p = await paidOrder()
            const r = await createSupplierOrder(p.order_id)
            expect([r.status, r.data.code]).toEqual([409, "routing_blocked"])
            expect(r.data.reasons.map((x: any) => x.code)).toEqual([code])
            const ex = (await exceptionsOf("no_eligible_supplier")).filter(
              (e) => e.order_id === p.order_id
            )
            expect(ex).toHaveLength(1)
            seen.push(code)
            await offers.updateSupplierOffers({
              id: offer.id,
              stock_observed_at: offer.stock_observed_at,
              cost_status: offer.cost_status,
              cost_amount_minor: offer.cost_amount_minor,
              cost_currency: offer.cost_currency,
            })
          }
        } finally {
          await offers.updateSupplierOffers({
            id: offer.id,
            stock_observed_at: new Date(),
            cost_status: "valid",
            cost_amount_minor: "700",
            cost_currency: "EUR",
          })
        }
        ev(
          `routing blocked with ${seen.join(", ")}; one no_eligible_supplier exception per order; no supplier order created`
        )
      })
    })

    describe("findings", () => {
      // F-01 depends on the fix on task/AG-015-F01-paid-cancel-refund (the
      // paid-order cancel guard). Without that file the defect still exists
      // and the probe stays a known failure (it.failing); with it the
      // probe asserts the new behaviour.
      const probe = F01_FIX_PRESENT ? it : it.failing
      probe(
        F01_FIX_PRESENT
          ? "F-01 (fixed by AG-015-F01): an admin cancel of a paid order is refused 409 refund_required, opens one cancellation_conflict exception and changes nothing"
          : "F-01 (known failure, fix pending on AG-015-F01): an admin cancel of a paid order is refused, refunds the capture, or opens an exception",
        async () => {
          const c = await paidOrder()
          const cancel = await apost(`/admin/orders/${c.order_id}/cancel`, {})
          const { data } = await query().graph({
            entity: "order",
            fields: [
              "status",
              "payment_collections.status",
              "payment_collections.payments.captures.amount",
              "payment_collections.payments.refunds.amount",
            ],
            filters: { id: c.order_id },
          })
          const pays = data[0].payment_collections.flatMap(
            (pc: any) => pc.payments
          )
          const sum = (xs: any[]) =>
            xs.reduce((a, x) => a + majorToMinor(x.amount, "eur")!, 0)
          const captured = sum(pays.flatMap((p: any) => p.captures ?? []))
          const refunded = sum(pays.flatMap((p: any) => p.refunds ?? []))
          const open = (
            await aget(
              `/admin/ac/exceptions?store_id=${STORE_A}&order_id=${c.order_id}&limit=100`
            )
          ).data.exceptions as any[]
          if (F01_FIX_PRESENT) {
            expect([cancel.status, cancel.data.code]).toEqual([
              409,
              "refund_required",
            ])
            expect(data[0].status).not.toBe("canceled")
            expect(captured).toBeGreaterThan(0)
            expect(refunded).toBe(0)
            const conflicts = open.filter(
              (e) => e.kind === "cancellation_conflict"
            )
            expect(conflicts).toHaveLength(1)
            // A second attempt opens no second exception (deduplicated).
            await apost(`/admin/orders/${c.order_id}/cancel`, {})
            const again = (
              await aget(
                `/admin/ac/exceptions?store_id=${STORE_A}&order_id=${c.order_id}&kind=cancellation_conflict&limit=100`
              )
            ).data.exceptions as any[]
            expect(again).toHaveLength(1)
            findings["F-01"].reproduced = false
            return
          }
          const safe =
            cancel.status >= 400 || refunded >= captured || open.length > 0
          findings["F-01"].reproduced =
            cancel.status === 200 &&
            data[0].status === "canceled" &&
            captured > 0 &&
            refunded === 0 &&
            open.length === 0
          expect(safe).toBe(true)
        }
      )
    })
  },
})
