import { execSync } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { asValue } from "@medusajs/framework/awilix"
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
  GOVERNANCE_PORT_KEY,
  type Authorization,
  type AuthorizeRequest,
  type GovernancePort,
} from "../../../src/lib/ops/governance-port"
import { EXCEPTION_PORT_KEY } from "../../../src/lib/ops/exception-port"
import { sharedSimulationConnector } from "../../../src/lib/supplier-orders/registry"
import { majorToMinor } from "../../../src/lib/finance/medusa-facts"
import { acmeTestSupplier } from "../../../src/lib/supplier/connectors/examples/acme-test"
import { SUPPLIER_MODULE } from "../../../src/modules/supplier"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../src/modules/supplier-catalogue"
import { SUPPLIER_OFFER_MODULE } from "../../../src/modules/supplier-offer"
import { FINANCE_LEDGER_MODULE } from "../../../src/modules/finance-ledger"
import {
  PHASE_B_STEPS,
  SimulationRecorder,
  renderReport,
} from "../../../src/lib/simulation"

/**
 * AG-015-02 phase B: the wave 2 features run as one business simulation, in
 * the style of phase A: refunds and returns (AG-009-03), order orchestration
 * (AG-009-04), pricing proposals (AG-012-02), marketing operations
 * (AG-013-02), the store registry (AG-014-01) and the commerce CEO cycles
 * (AG-011-02).
 *
 * TEST-ONLY. The spec never imports a wave 2 module statically. Each section
 * runs only where its module directory exists on the base and is recorded as
 * todo (it.todo, TODO in the report) otherwise, so it can sit on a base
 * without wave 2 and starts to run when wave 2 is merged. Request shapes
 * follow each package's own integration spec; nothing here was run against an
 * integrated wave 2 base unless the run report says so.
 *
 * Real: the governance module answers every authorize call except where a
 * step says "scripted-governance" (refunds, returns and the allowed price
 * apply, where the real policy would deny or ask for an approval this spec
 * does not model); exceptions go to the real ops_exception module; order
 * facts come from Medusa. Stand-ins, labelled per step in the report: the
 * Stripe fixture server with locally signed webhooks, the simulation
 * supplier connector, the in-memory mail transport, a scripted Stripe refund
 * executor (the fixture has no refund API) and the mock ad channel adapters.
 * No live service, no money, no personal data.
 *
 * Run alone: pnpm test:integration:http --testMatch '<rootDir>/integration-tests/http/simulation/phase-b.spec.ts'
 * The run writes docs/org/reports/PROMPT-009-015/simulation/phase-b-run.md
 * unless SIMULATION_REPORT=off.
 */

applyTestEnv()
process.env.AC_ENVIRONMENT = "test"
process.env.MAIL_TRANSPORT = "memory"
for (const k of [
  "SUPPLIER_ORDERS_ADMIN_RATE_LIMIT",
  "FINANCE_ADMIN_RATE_LIMIT",
  "EXCEPTIONS_ADMIN_RATE_LIMIT",
  "GOVERNANCE_ADMIN_RATE_LIMIT",
  "POST_PURCHASE_ADMIN_RATE_LIMIT",
  "ORDER_OPS_ADMIN_RATE_LIMIT",
  "PRICING_ADMIN_RATE_LIMIT",
  "MARKETING_ADMIN_RATE_LIMIT",
  "STORES_ADMIN_RATE_LIMIT",
  "STORE_REGISTRY_ADMIN_RATE_LIMIT",
  "COMMERCE_CEO_ADMIN_RATE_LIMIT",
])
  process.env[k] = "100000"
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
jest.setTimeout(300 * 1000)

const SRC = resolve(__dirname, "../../../src")
const has = (rel: string) => existsSync(join(SRC, rel))
// eslint-disable-next-line @typescript-eslint/no-var-requires
const load = (rel: string): any => require(join(SRC, rel))

/** Which wave 2 modules are on this base. */
const ON = {
  refunds: has("modules/post-purchase/index.ts"),
  orderOps: has("modules/order-ops/index.ts"),
  pricing: has("modules/pricing/index.ts"),
  marketing: has("modules/marketing-ops/index.ts"),
  stores: has("modules/store-registry/index.ts"),
  ceo: has("modules/commerce-ceo/index.ts"),
}
const MISSING = (mod: string, pkg: string) =>
  `${pkg}: src/modules/${mod} is not on this base`

const SUP = "acme-sim"
const SO = "/admin/ac/supplier-orders"
const PP = "/admin/ac/post-purchase"
const OO = "/admin/ac/order-ops"
const PR = "/admin/ac/pricing"
const MK = "/admin/ac/marketing"
const ST = "/admin/ac/store-registry"
const CEO = "/admin/ac/commerce-ceo"
const DAY_MS = 86_400_000

const phaseB = new SimulationRecorder(
  "Phase B: wave 2 business simulation (refunds, order operations, pricing, marketing, store registry, CEO)",
  PHASE_B_STEPS
)

/** Scripted governance: stands in only where a step is labelled so. */
class ScriptedGovernance implements GovernancePort {
  decision: Authorization["decision"] = "allow"
  calls: AuthorizeRequest[] = []
  confirms: { key: string; status: string; amount_minor?: number }[] = []
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
    if (this.decision === "allow")
      return {
        decision: "allow",
        policy_version: "scripted-v1",
        reservation_id: "res_scripted",
      }
    if (this.decision === "deny")
      return {
        decision: "deny",
        policy_version: "scripted-v1",
        reasons: ["paused"],
      }
    return {
      decision: "require_approval",
      policy_version: "scripted-v1",
      reasons: ["level_3"],
      approval_request_id: "apr_scripted_1",
    }
  }
  async confirm(
    ref: { idempotency_key: string },
    o: { status: string; amount_minor?: number }
  ) {
    this.confirms.push({ key: ref.idempotency_key, ...o })
  }
  async isPaused() {
    return false
  }
}

/** SIMULATED Stripe TEST refund boundary: scripted answers, every call recorded. */
class ScriptedRefundExecutor {
  next: (r: any) => any = (r) => ({
    kind: "refund",
    refund: {
      id: `re_${String(r.refund_request_id).slice(-8)}_${r.attempt}`,
      status: "succeeded",
      amount_minor: r.amount_minor,
      currency: r.currency,
    },
  })
  lookupNext: any = { kind: "absent" }
  readonly succeed = this.next
  creates: { req: any; decision: string }[] = []
  lookups: any[] = []
  async create(req: any, a: Authorization) {
    this.creates.push({ req, decision: a.decision })
    return this.next(req)
  }
  async lookup(ref: any) {
    this.lookups.push(ref)
    return this.lookupNext
  }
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
    join(dir, "phase-b-run.md"),
    renderReport(
      [phaseB],
      {
        run_at: new Date().toISOString(),
        base: `commit ${base}; wave 2 modules on base: ${
          Object.entries(ON)
            .filter(([, v]) => v)
            .map(([k]) => k)
            .join(", ") || "none"
        }`,
        command:
          "pnpm test:integration:http --testMatch '<rootDir>/integration-tests/http/simulation/phase-b.spec.ts'",
        environment: "AC_ENVIRONMENT=test, local Postgres and Redis",
      },
      []
    ) + "\n"
  )
})

/** One step as one Jest test; a step whose module is missing is it.todo. */
function step(
  id: string,
  present: boolean,
  missing: string,
  fn: (ev: (line: string) => void) => Promise<void>
) {
  const s = phaseB.list().find((r) => r.step.id === id)!.step
  const name = `${s.id} [${s.label}] ${s.title}`
  if (!present) {
    phaseB.markTodo(id, `blocked: ${missing}`)
    return it.todo(`${name} (blocked: ${missing})`)
  }
  it(name, () => phaseB.run(id, fn))
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let STORE_A = ""
    let admin: { headers: Record<string, string> }
    let reviewer: { headers: Record<string, string> }
    let adminId = ""
    let reviewerId = ""
    let realGovernance: any
    const ok = { validateStatus: () => true }
    const connector = () => sharedSimulationConnector()
    const scripted = new ScriptedGovernance()
    const executor = new ScriptedRefundExecutor()
    let seq = 0
    const key = (p: string) => `sim-b-${p}-${Date.now()}-${++seq}`

    const storeHeaders = () => ({
      "x-publishable-api-key": seed.publishable_key,
    })
    const sget = (path: string) =>
      api.get(path, { ...ok, headers: storeHeaders() })
    const spost = (path: string, body: unknown = {}) =>
      api.post(path, body, { ...ok, headers: storeHeaders() })
    const aget = (path: string, h = admin) => api.get(path, { ...ok, ...h })
    const apost = (path: string, body: unknown = {}, h = admin) =>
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

    async function startedCart(sku: string, quantity: number) {
      const cart = await spost("/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(cart.status).toBe(200)
      const cartId = cart.data.cart.id as string
      expect(
        (
          await spost(`/store/carts/${cartId}/line-items`, {
            variant_id: (await variant(sku)).id,
            quantity,
          })
        ).status
      ).toBe(200)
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
          (
            await api.get(`/store/ac/orders/${s.orderRef}/status`, {
              ...ok,
              headers: { ...storeHeaders(), "x-ac-order-token": s.token },
            })
          ).data.state === "paid"
      )
      return { ...s, order_id: o.order_id as string }
    }

    async function capturedMinor(order_id: string) {
      const { data } = await query().graph({
        entity: "order",
        fields: ["payment_collections.payments.captures.amount"],
        filters: { id: order_id },
      })
      return data[0].payment_collections
        .flatMap((c: any) => c.payments)
        .flatMap((p: any) => p.captures ?? [])
        .map((c: any) => majorToMinor(c.amount, "eur")!)
        .reduce((a: number, b: number) => a + b, 0) as number
    }

    async function exceptionsOf(kind: string, store = STORE_A, order = "") {
      const r = await aget(
        `/admin/ac/exceptions?store_id=${store}&kind=${kind}${
          order ? `&order_id=${order}` : ""
        }&limit=100`
      )
      expect(r.status).toBe(200)
      return r.data.exceptions as any[]
    }

    /** Synthetic PROMPT-004 supplier rows (as phase A). */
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

    const bearer = (actor_id: string, auth_identity_id: string) => ({
      headers: {
        authorization: `Bearer ${generateJwtToken(
          {
            actor_id,
            actor_type: "user",
            auth_identity_id,
            app_metadata: { user_id: actor_id },
          },
          { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
        )}`,
      },
    })

    // ----- pricing and marketing fixtures (set up once, only where present)
    let priceStore = ""
    let priceVariant = ""
    let MK_A = ""
    let MK_B = ""
    const PRICE = 2500

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      STORE_A = seed.sales_channel_id
      realGovernance = container.resolve(GOVERNANCE_PORT_KEY)
      const email = "simulation-b-admin@example.test"
      const user = await container.resolve(Modules.USER).createUsers({ email })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [{ provider: "emailpass", entity_id: email }],
          app_metadata: { user_id: user.id },
        })
      adminId = user.id
      admin = bearer(user.id, identity.id)
      const second = await container
        .resolve(Modules.USER)
        .createUsers({ email: "simulation-b-reviewer@example.test" })
      reviewerId = second.id
      reviewer = bearer(second.id, "authid_sim_reviewer")
      await seedSupplier()

      if (ON.pricing) {
        const { storeSetup } = load("modules/store-launch/setup")
        // a variant seedSupplier gave no offer: the pricing cost source needs
        // exactly one ex-VAT offer in the store currency (lower-case eur)
        priceVariant = (await variant("DEMO-NOTE-A6")).id
        await (
          container.resolve(SUPPLIER_OFFER_MODULE) as any
        ).createSupplierOffers([
          {
            supplier_id: SUP,
            external_variant_id: "ext_pricing_sim_1",
            variant_id: priceVariant,
            cost_currency: "eur",
            cost_amount_minor: "800",
            cost_includes_vat: false,
            cost_observed_at: new Date(),
            cost_status: "valid",
          },
        ])
        priceStore = (
          await storeSetup(container).createStore({
            name: "Simulation pricing store",
            market: "nl",
            locales: ["nl-NL"],
            storefront_url: "https://nl.simulation-pricing.example.test",
            stock_location_id: seed.stock_location_id,
          })
        ).store.id
        await storeSetup(container).setStorePrices(priceStore, [
          { variant_id: priceVariant, amount: PRICE, currency: "eur" },
        ])
        // AG-012-02 reads the cost from the variant's supplier offer and the rest
        // from a server-side cost profile (SEC-W2-01); both synthetic.
        const cp = await apost(`${PR}/cost-profiles`, {
          store_id: priceStore,
          rule_set: {
            version: "rules-sim-1",
            min_contribution_margin_bp: 2000,
            max_change_bp: 2000,
            min_hours_between_changes: 0,
            rounding: "none",
          },
          components: {
            supplier_shipping: { amount_minor: 300, class: "known" },
            packaging: { amount_minor: 0, class: "known" },
            return_allowance: { amount_minor: 0, class: "estimated" },
            refund_allowance: { amount_minor: 0, class: "estimated" },
            chargeback_allowance: { amount_minor: 0, class: "estimated" },
            advertising_allocation: { amount_minor: 0, class: "allocated" },
            other: { amount_minor: 0, class: "estimated" },
          },
          fee_schedule: { fee_bp: 150, fee_fixed_minor: 25, class: "known" },
        })
        expect(cp.status).toBe(201)
      }
      if (ON.marketing) {
        const [a, b] = await container
          .resolve(Modules.SALES_CHANNEL)
          .createSalesChannels([
            { name: "Simulation marketing A" },
            { name: "Simulation marketing B" },
          ])
        MK_A = a.id
        MK_B = b.id
      }
    })

    // The scripted governance is shared by every workflow that runs while a step
    // is bound, and a paid order starts supplier-order work in the background
    // (events). Steps therefore assert only on the calls of their own action
    // (B-03 flaked when a supplier-order confirm landed first).
    const callsOf = (action: string) =>
      scripted.calls.filter((c: any) => c.action === action)
    const refundConfirms = () =>
      scripted.confirms.filter((c: any) => String(c.key).startsWith("refund:"))

    afterEach(async () => {
      container.register(GOVERNANCE_PORT_KEY, asValue(realGovernance))
      await apost("/admin/ac/governance/pauses/lift", {
        scope: "supplier_orders",
        reason: "simulation_cleanup",
      })
      connector().setDefaultScenario("accept")
      scripted.decision = "allow"
      scripted.calls = []
      scripted.confirms = []
      executor.creates = []
      executor.lookups = []
      executor.lookupNext = { kind: "absent" }
      executor.next = executor.succeed
    })

    // =================================================================
    // Refunds, returns, risk (AG-009-03)
    // =================================================================
    describe("refunds and returns (AG-009-03)", () => {
      const needs = MISSING("post-purchase", "AG-009-03")

      /** Scripted ports for the post-purchase workflows (labelled in the report). */
      function bindRefunds() {
        container.register(GOVERNANCE_PORT_KEY, asValue(scripted))
        const { REFUND_EXECUTOR_KEY, ORDER_PAYMENT_FACTS_KEY } = load(
          "workflows/post-purchase/sources"
        )
        const { medusaOrderPayments } = load("workflows/post-purchase/sources")
        container.register(REFUND_EXECUTOR_KEY, asValue(executor))
        // Real Medusa payment facts; a SIMULATED PaymentIntent reference
        // stands in where the Stripe fixture payment carries none.
        const medusa = medusaOrderPayments(container)
        container.register(
          ORDER_PAYMENT_FACTS_KEY,
          asValue({
            read: async (id: string) => {
              const f = await medusa.read(id)
              if (!f) return f
              return {
                ...f,
                payments: f.payments.map((p: any) => ({
                  ...p,
                  provider_payment_ref:
                    p.provider_payment_ref ??
                    `pi_sim_${String(p.payment_id).slice(-10)}`,
                })),
              }
            },
          })
        )
      }

      const refundBody = (
        order_id: string,
        amount_minor: number,
        over = {}
      ) => ({
        store_id: STORE_A,
        order_id,
        amount_minor,
        currency: "eur",
        reason_code: "damaged",
        idempotency_key: key("refund"),
        ...over,
      })
      const rpost = (p: string, b: unknown) => apost(`${PP}${p}`, b)
      const rget = (p: string) => aget(`${PP}${p}`)

      step("B-01", ON.refunds, needs, async (ev) => {
        bindRefunds()
        const c = await paidOrder()
        const captured = await capturedMinor(c.order_id)
        const amount = Math.floor(captured / 2)
        const created = await rpost("/refunds", refundBody(c.order_id, amount))
        expect(created.status).toBe(201)
        const id = created.data.refund.id as string
        const ex = await rpost(`/refunds/${id}/execute`, {
          store_id: STORE_A,
        })
        expect(ex.status).toBe(200)
        expect(ex.data).toMatchObject({ attempt: 1, outcome: "succeeded" })
        expect(callsOf("refund.execute")[0]).toMatchObject({
          action: "refund.execute",
          store_id: STORE_A,
          amount_minor: amount,
          currency: "eur",
          idempotency_key: `refund:${id}:attempt:1:g1`,
        })
        expect(executor.creates).toHaveLength(1)
        expect(executor.creates[0].req.idempotency_key).toBe(
          `ac-refund:${id}:a1`
        )
        const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
        const refundEntries = (
          await ledger.listEntries({
            store_id: STORE_A,
            order_id: c.order_id,
          })
        ).entries.filter((e: any) => e.kind === "customer_refund_ref")
        expect(refundEntries).toHaveLength(1)
        expect(refundEntries[0]).toMatchObject({
          amount_minor: -amount,
          refund_request_id: id,
          source: "stripe_test", // contract 13
        })
        // A repeat sends nothing and books nothing.
        expect(
          (await rpost(`/refunds/${id}/execute`, { store_id: STORE_A })).data
            .code
        ).toBe("invalid_state")
        expect(
          (await rpost(`/refunds/${id}/reconcile`, { store_id: STORE_A }))
            .status
        ).toBe(200)
        expect(executor.creates).toHaveLength(1)
        const after = (
          await ledger.listEntries({
            store_id: STORE_A,
            order_id: c.order_id,
          })
        ).entries.filter((e: any) => e.kind === "customer_refund_ref")
        expect(after).toHaveLength(1)
        ev(
          `refund ${id} of ${amount} of ${captured} captured: governance allow, one scripted Stripe TEST create, one ledger reference entry, repeat execute refused invalid_state`
        )
      })

      step("B-02", ON.refunds, needs, async (ev) => {
        bindRefunds()
        const c = await paidOrder()
        const captured = await capturedMinor(c.order_id)
        expect(
          (await rpost("/refunds", refundBody(c.order_id, captured + 1))).data
        ).toMatchObject({
          code: "refund_exceeds_captured",
          capacity_minor: captured,
        })
        const part = Math.floor(captured / 4)
        const results = await Promise.all(
          Array.from({ length: 10 }, () =>
            rpost("/refunds", refundBody(c.order_id, part))
          )
        )
        const created = results.filter((r) => r.status === 201).length
        const refused = results.filter(
          (r) => r.data.code === "refund_exceeds_captured"
        ).length
        expect(created).toBe(4)
        expect(refused).toBe(6)
        expect(executor.creates).toHaveLength(0)
        ev(
          `captured ${captured}: over-capture refused with capacity ${captured}; 10 parallel requests of ${part}: ${created} created, ${refused} refused; nothing sent to Stripe`
        )
      })

      step("B-03", ON.refunds, needs, async (ev) => {
        bindRefunds()
        const c = await paidOrder()
        const amount = Math.floor((await capturedMinor(c.order_id)) / 3)
        const id = (await rpost("/refunds", refundBody(c.order_id, amount)))
          .data.refund.id as string
        executor.next = () => ({ kind: "unknown", code: "stripe_no_answer" })
        const ex = await rpost(`/refunds/${id}/execute`, {
          store_id: STORE_A,
        })
        expect(ex.data).toMatchObject({
          outcome: "uncertain",
          refund: { status: "submitted" },
        })
        expect(refundConfirms()).toHaveLength(0)
        const open = await exceptionsOf("payment_uncertain", STORE_A)
        expect(open.filter((e) => e.subject_id === id)).toHaveLength(1)
        expect(
          (await rpost(`/refunds/${id}/execute`, { store_id: STORE_A })).data
            .code
        ).toBe("invalid_state")
        executor.lookupNext = {
          kind: "found",
          refund: {
            id: "re_found_sim",
            status: "succeeded",
            amount_minor: amount,
            currency: "eur",
          },
        }
        const rec = await rpost(`/refunds/${id}/reconcile`, {
          store_id: STORE_A,
        })
        expect(rec.data).toMatchObject({
          outcome: "succeeded",
          refund: { status: "succeeded", provider_refund_id: "re_found_sim" },
        })
        expect(executor.creates).toHaveLength(1)
        expect(refundConfirms()).toEqual([
          {
            key: `refund:${id}:attempt:1:g1`,
            status: "succeeded",
            amount_minor: amount,
          },
        ])
        ev(
          `unknown answer: refund ${id} stays submitted, one payment_uncertain exception, reconcile by lookup settled it, Stripe create called once`
        )
      })

      step("B-04", ON.refunds, needs, async (ev) => {
        bindRefunds()
        const c = await paidOrder("DEMO-MUG-STD", 2)
        const { data } = await query().graph({
          entity: "order",
          fields: ["items.id"],
          filters: { id: c.order_id },
        })
        const line_id = data[0].items[0].id as string
        const created = await rpost("/returns", {
          store_id: STORE_A,
          order_id: c.order_id,
          lines: [{ order_line_id: line_id, quantity: 1 }],
          reason_code: "damaged",
          idempotency_key: key("return"),
        })
        expect(created.status).toBe(201)
        const r = created.data.return_request
        expect(r.status).toBe("under_review")
        const auth = await rpost(`/returns/${r.id}/decide`, {
          store_id: STORE_A,
          decision: "authorise",
          reason_code: "checked",
        })
        expect(auth.data.return_request.status).toBe("authorised")
        expect(callsOf("return.authorise").slice(-1)[0]).toMatchObject({
          action: "return.authorise",
          resource: { type: "return_request", id: r.id },
        })
        const tr = (to: string, extra: Record<string, unknown> = {}) =>
          rpost(`/returns/${r.id}/transition`, {
            store_id: STORE_A,
            to,
            reason_code: "update",
            ...extra,
          })
        expect((await tr("in_transit")).data.code).toBe(
          "supplier_return_ref_required"
        )
        expect(
          (await tr("in_transit", { supplier_return_ref: "RMA-SIM-1" })).data
            .return_request.status
        ).toBe("in_transit")
        expect(
          (await tr("received", { evidence_ref: "scan:sim-1" })).data
            .return_request.status
        ).toBe("received")
        // One of the two mugs comes back: the customer is owed that unit's
        // paid share of the line, without shipping (shipping only on the
        // return that completes the withdrawal; B119-08 D1, IR-W2-111, and
        // the 12 Dec decision "return shipping refunds capped at shipping
        // paid"). Half the capture would include half the shipping and is
        // refused with 409 refund_exceeds_return.
        const { data: lines } = await query().graph({
          entity: "order",
          fields: ["id", "items.id", "items.quantity", "items.unit_price"],
          filters: { id: c.order_id },
        })
        const item = lines[0].items.find((i: any) => i.id === line_id)
        // One unit's paid price (VAT included, no discount in this scenario):
        // the stored unit_price, read independently of the cap's own totals.
        const u = item.unit_price
        const amount = Math.round(
          Number(u !== null && typeof u === "object" ? u.numeric : u) * 100
        )
        expect(Number.isSafeInteger(amount) && amount > 0).toBe(true)
        expect(amount).toBeLessThan(
          Math.floor((await capturedMinor(c.order_id)) / 2)
        )
        const tooMuch = await rpost(
          "/refunds",
          refundBody(c.order_id, amount + 1, {
            return_request_id: r.id,
            reason_code: "customer_return",
          })
        )
        expect([
          tooMuch.status,
          tooMuch.data.code,
          tooMuch.data.max_minor,
        ]).toEqual([409, "refund_exceeds_return", amount])
        const refund = await rpost(
          "/refunds",
          refundBody(c.order_id, amount, {
            return_request_id: r.id,
            reason_code: "customer_return",
          })
        )
        expect(refund.status).toBe(201)
        expect(Number(refund.data.refund.amount_minor)).toBe(amount)
        // Closing needs the linked refund to be settled first.
        expect((await tr("closed")).data.code).toBe("invalid_state")
        await rpost(`/refunds/${refund.data.refund.id}/execute`, {
          store_id: STORE_A,
        })
        const closed = await tr("closed")
        expect(closed.data.return_request).toMatchObject({
          status: "closed",
          refund_request_id: refund.data.refund.id,
        })
        ev(
          `return ${r.id}: under_review, authorised (governance return.authorise), in_transit with RMA, received, linked refund ${refund.data.refund.id} executed, closed`
        )
      })

      step("B-05", ON.refunds, needs, async (ev) => {
        // Synthetic Medusa order: billing and shipping countries differ and
        // the total is high (no payment needed to screen).
        const order: { id: string } = await (
          container.resolve(Modules.ORDER) as any
        ).createOrders({
          currency_code: "eur",
          sales_channel_id: STORE_A,
          email: `risk-${Date.now()}@example.test`,
          items: [{ title: "Synthetic item", quantity: 2, unit_price: 450 }],
          shipping_address: { country_code: "nl" },
          billing_address: { country_code: "be" },
        } as never)
        const r = await rpost("/risk", {
          store_id: STORE_A,
          order_id: order.id,
        })
        expect(r.status).toBe(201)
        expect(r.data.assessment).toMatchObject({
          order_id: order.id,
          decision: "risk_review",
          // A first order (fresh e-mail) of 900 EUR is also over the B135-03
          // new-customer threshold (150 EUR default).
          reasons: [
            "new_customer_high_value",
            "address_mismatch",
            "high_value",
          ],
        })
        expect(JSON.stringify(r.data.assessment)).not.toContain("example.test")
        const opened = (await exceptionsOf("risk_review", STORE_A)).filter(
          (e) => e.subject_id === order.id
        )
        expect(opened).toHaveLength(1)
        const again = await rpost("/risk", {
          store_id: STORE_A,
          order_id: order.id,
        })
        expect(again.status).toBe(200)
        expect(
          (await exceptionsOf("risk_review", STORE_A)).filter(
            (e) => e.subject_id === order.id
          )
        ).toHaveLength(1)
        ev(
          `order ${order.id}: risk_review with address_mismatch and high_value, one exception, a repeat opened none`
        )
      })
    })

    // =================================================================
    // Order orchestration (AG-009-04)
    // =================================================================
    describe("order operations (AG-009-04)", () => {
      const needs = MISSING("order-ops", "AG-009-04")
      const opsStatus = async (order_id: string) =>
        (await aget(`${OO}/${order_id}?store_id=${STORE_A}`)).data.order_ops
          ?.status as string | undefined

      /** Advances until the order has reached `target` (the order.placed subscriber may have run already). */
      async function advanceTo(order_id: string, target: string) {
        await waitFor(async () => {
          await apost(`${OO}/${order_id}/advance`, { store_id: STORE_A })
          return (await opsStatus(order_id)) === target ? true : null
        })
      }

      step("B-06", ON.orderOps, needs, async (ev) => {
        const c = await paidOrder()
        await advanceTo(c.order_id, "fulfilled")
        const trace = (
          await aget(`${SO}/orders/${c.order_id}/trace?store_id=${STORE_A}`)
        ).data.trace.supplier_orders
        expect(trace).toHaveLength(1)
        expect(connector().sendCount(trace[0].idempotency_key)).toBe(1)
        // The notice sender runs asynchronously after the order advances: read
        // the detail once every notice has left pending/sending (a notice that
        // is still queued has no effect_mode yet; red on slow CI runners).
        const detail = await waitFor(async () => {
          const d = (await aget(`${OO}/${c.order_id}?store_id=${STORE_A}`)).data
          return d.notices.every(
            (n: any) => n.status !== "pending" && n.status !== "sending"
          )
            ? d
            : null
        })
        const to = detail.transitions.map((t: any) => t.to)
        expect(new Set(to).size).toBe(to.length)
        expect(to).toEqual(
          expect.arrayContaining(["routed", "in_fulfilment", "fulfilled"])
        )
        for (const n of detail.notices) expect(n.effect_mode).toBe("simulation")
        // The carrier reports delivery (admin records it): the order completes.
        const so = trace[0]
        for (const next of ["out_for_delivery", "delivered"]) {
          const r = await apost(
            `${SO}/${so.id}/shipments/${so.shipments[0].id}/status`,
            { store_id: STORE_A, status: next }
          )
          expect([next, r.status]).toEqual([next, 200])
        }
        await waitFor(async () =>
          (await opsStatus(c.order_id)) === "completed" ? true : null
        )
        // A further advance changes nothing and sends nothing more.
        await apost(`${OO}/${c.order_id}/advance`, { store_id: STORE_A })
        expect(connector().sendCount(so.idempotency_key)).toBe(1)
        const open = [
          ...(await exceptionsOf("supplier_submission_uncertain")),
          ...(await exceptionsOf("supplier_rejected")),
        ].filter((e) => e.order_id === c.order_id)
        expect(open).toEqual([])
        ev(
          `order ${c.order_id}: ${to.length} transitions to completed, 1 supplier order, 1 send, notices ${detail.notices
            .map((n: any) => `${n.kind}:${n.status}`)
            .join(",")}`
        )
      })

      step("B-07", ON.orderOps, needs, async (ev) => {
        const orders = [await paidOrder(), await paidOrder(), await paidOrder()]
        await Promise.all(
          orders.flatMap((o) =>
            [0, 1].map(() =>
              apost(`${OO}/${o.order_id}/advance`, { store_id: STORE_A })
            )
          )
        )
        for (const o of orders) await advanceTo(o.order_id, "fulfilled")
        for (const o of orders) {
          const trace = (
            await aget(`${SO}/orders/${o.order_id}/trace?store_id=${STORE_A}`)
          ).data.trace.supplier_orders
          expect(trace).toHaveLength(1)
          expect(connector().sendCount(trace[0].idempotency_key)).toBe(1)
          const to = (
            await aget(`${OO}/${o.order_id}?store_id=${STORE_A}`)
          ).data.transitions.map((t: any) => t.to)
          expect(new Set(to).size).toBe(to.length)
        }
        ev(
          `3 paid orders, 2 concurrent advances each: all fulfilled, one supplier order and one send each, no repeated transition`
        )
      })
    })

    // =================================================================
    // Pricing proposals (AG-012-02)
    // =================================================================
    describe("pricing (AG-012-02)", () => {
      const needs = MISSING("pricing", "AG-012-02")
      const livePrice = () => {
        const { MedusaStorePrices } = load("workflows/pricing/store-prices")
        return new MedusaStorePrices(container).read(
          priceStore,
          priceVariant,
          null
        ) as Promise<number>
      }
      const setPrice = (amount: number) => {
        const { storeSetup } = load("modules/store-launch/setup")
        return storeSetup(container).setStorePrices(priceStore, [
          { variant_id: priceVariant, amount, currency: "eur" },
        ])
      }
      const pget = (p: string) => aget(`${PR}${p}`)
      const ppost = (p: string, b: unknown) => apost(`${PR}${p}`, b)
      const propose = async (proposed_minor: number) => {
        const r = await ppost("/proposals", {
          store_id: priceStore,
          variant_id: priceVariant,
          mode: "admin",
          proposed_minor,
          reason_code: "supplier_cost_up",
        })
        expect([r.status, r.data.code]).toEqual([201, undefined])
        return r.data.proposal
      }

      step("B-08", ON.pricing, needs, async (ev) => {
        const p = await propose(2700)
        expect(p).toMatchObject({
          status: "proposed",
          current_minor: PRICE,
          proposed_minor: 2700,
          preview: expect.objectContaining({
            old_minor: PRICE,
            new_minor: 2700,
          }),
        })
        const denied = await ppost(`/proposals/${p.id}/apply`, {
          store_id: priceStore,
        })
        expect([denied.status, denied.data.code]).toEqual([
          403,
          "governance_denied",
        ])
        expect(await livePrice()).toBe(PRICE)
        const read = await pget(`/proposals/${p.id}?store_id=${priceStore}`)
        expect(read.data.proposal.status).toBe("proposed")
        ev(
          `proposal ${p.id} ${PRICE} -> 2700 previewed (estimated); real governance denied price.apply (live, level 0); live price stays ${PRICE}`
        )
      })

      step("B-09", ON.pricing, needs, async (ev) => {
        container.register(GOVERNANCE_PORT_KEY, asValue(scripted))
        const p = await propose(2700)
        const applied = await ppost(`/proposals/${p.id}/apply`, {
          store_id: priceStore,
        })
        expect(applied.status).toBe(200)
        expect(applied.data.proposal.status).toBe("applied")
        expect(applied.data.history).toMatchObject({
          old_minor: PRICE,
          new_minor: 2700,
          verification: "verified",
          verified_minor: 2700,
        })
        expect(await livePrice()).toBe(2700)
        expect(callsOf("price.apply")[0]).toMatchObject({
          action: "price.apply",
          store_id: priceStore,
          idempotency_key: `price.apply:${p.id}:1`,
        })
        const first = applied.data.history
        const rb = await ppost(`/history/${first.id}/rollback`, {
          store_id: priceStore,
        })
        expect(rb.status).toBe(201)
        expect(rb.data.proposal).toMatchObject({
          source: "rollback",
          proposed_minor: PRICE,
        })
        expect(
          (
            await ppost(`/proposals/${rb.data.proposal.id}/apply`, {
              store_id: priceStore,
            })
          ).status
        ).toBe(200)
        expect(await livePrice()).toBe(PRICE)
        const history = (await pget(`/history?store_id=${priceStore}`)).data
          .history
        expect(history).toHaveLength(2)
        expect(history[1]).toEqual(first)
        ev(
          `apply ${PRICE} -> 2700 verified in history, rollback applied back to ${PRICE}, history appended (2 rows), first row unchanged`
        )
      })

      step("B-10", ON.pricing, needs, async (ev) => {
        await propose(2700)
        await setPrice(1500)
        const run = await ppost("/alerts/run", { store_id: priceStore })
        expect(run.data).toMatchObject({ checked: 1, raised: 1, exceptions: 1 })
        const again = await ppost("/alerts/run", { store_id: priceStore })
        expect(again.data).toMatchObject({ raised: 0, exceptions: 0 })
        const open = (await pget(`/alerts?store_id=${priceStore}&status=open`))
          .data.alerts
        expect(open).toEqual([
          expect.objectContaining({ kind: "margin_below_minimum" }),
        ])
        const ex = await exceptionsOf("price_changed", priceStore)
        expect(
          ex.filter((e) => e.reason_code === "margin_below_minimum")
        ).toHaveLength(1)
        expect(await livePrice()).toBe(1500)
        ev(
          "live price 1500 under the minimum margin: one alert, one price_changed exception (real exception module); the second run raised none; the price was not changed by the alert"
        )
      })
    })

    // =================================================================
    // Marketing operations (AG-013-02)
    // =================================================================
    describe("marketing (AG-013-02)", () => {
      const needs = MISSING("marketing-ops", "AG-013-02")
      let clock = () => new Date()
      const today = () => clock().toISOString().slice(0, 10)
      const plusDays = (n: number) =>
        new Date(clock().getTime() + n * DAY_MS).toISOString().slice(0, 10)
      const hdr = (store: string, who = admin) => ({
        ...ok,
        headers: { ...who.headers, "x-ac-store-id": store },
      })
      const mget = (p: string, store = MK_A, who = admin) =>
        api.get(`${MK}${p}`, hdr(store, who))
      const mpost = (p: string, b: unknown = {}, store = MK_A, who = admin) =>
        api.post(`${MK}${p}`, b, hdr(store, who))
      let adapters: Record<string, any> = {}
      const validation = new Map<string, any>()

      function bindMarketing() {
        const { MockChannelAdapter } = load("lib/marketing-channels/mock")
        const src = load("workflows/marketing-ops/sources")
        const now = () => clock()
        adapters = {
          mock_google_ads: new MockChannelAdapter("google_ads", {
            now,
            scripts: {},
            spend_delay_s: 3600,
          }),
          mock_meta_ads: new MockChannelAdapter("meta_ads", {
            now,
            scripts: {},
          }),
          mock_email: new MockChannelAdapter("email", { now, scripts: {} }),
        }
        container.register(src.MARKETING_CLOCK_KEY, asValue({ now }))
        container.register(
          src.MARKETING_MAILER_KEY,
          asValue(new src.MockMailOutbox())
        )
        container.register(
          src.MARKETING_ADAPTERS_KEY,
          asValue({
            get: (id: string) => adapters[id] ?? null,
            keyLookupGuaranteed: () => true,
          })
        )
        container.register(
          src.MARKETING_VALIDATION_FACTS_KEY,
          asValue({
            read: async (link_id: string) => validation.get(link_id) ?? null,
          })
        )
        container.register(
          src.MARKETING_PRODUCT_FACTS_KEY,
          asValue({
            read: async () => ({
              title: "Linen tote",
              material: "linen",
              origin_country: "pt",
            }),
          })
        )
      }
      const passing = (link_id: string, store_id: string) => ({
        run_id: `vrun_${link_id}`,
        link_id,
        product_id: `prod_${link_id}`,
        store_id,
        effective_status: "passed_with_warnings",
        finished_at: clock().toISOString(),
        margin_pairs: [
          {
            variant_id: "var_1",
            market: "nl",
            status: "passed_with_warnings",
            calculation: {
              net_price: "2479",
              contribution: "1000",
              margin_bp: "4033",
            },
          },
        ],
      })

      async function plan(channel: string, link: string) {
        validation.set(link, passing(link, MK_A))
        const r = await mpost("/plans", {
          link_id: link,
          market: "nl",
          objective: "sales",
          channels: [channel],
          idempotency_key: key("plan"),
        })
        expect(r.status).toBe(201)
        return r.data.plan
      }

      step("B-11", ON.marketing, needs, async (ev) => {
        bindMarketing()
        const p = await plan("google_ads", `link_${++seq}`)
        expect(
          (await mpost(`/plans/${p.id}/approve`, {}, MK_A, reviewer)).status
        ).toBe(200)
        const cr = await mpost("/creatives", {
          plan_id: p.id,
          channel: "google_ads",
          locale: "nl-NL",
          headline: "Linen tote",
          body: "Made of linen.",
          claims: [{ key: "material", value: "linen" }],
        })
        expect(cr.data.creative.status).toBe("checked")
        expect(
          (
            await mpost(
              `/creatives/${cr.data.creative.id}/approve`,
              {},
              MK_A,
              reviewer
            )
          ).status
        ).toBe(200)
        const camp = await mpost("/campaigns", {
          plan_id: p.id,
          channel: "google_ads",
          name: "Simulation tote",
          daily_minor: 1000,
          currency: "eur",
          start_day: today(),
          end_day: plusDays(4),
          creative_ids: [cr.data.creative.id],
          idempotency_key: key("camp"),
        })
        expect(camp.status).toBe(201)
        const id = camp.data.campaign.id as string
        for (const s of ["submit", "review", "approve", "schedule"]) {
          const r = await mpost(`/campaigns/${id}/${s}`)
          expect([s, r.status]).toEqual([s, 200])
        }
        const actor = { type: "admin", id: adminId }
        await realGovernance.setBudgetLimit(
          {
            category: "advertising",
            mode: "simulation",
            store_id: null,
            period: "total",
            period_start: "2026-01-01T00:00:00.000Z",
            currency: "eur",
            limit_minor: 1_000_000,
          },
          actor
        )
        const first = await mpost(`/campaigns/${id}/activate`)
        expect([first.status, first.data.code]).toEqual([
          403,
          "approval_required",
        ])
        expect(adapters.mock_google_ads.providerCampaignCount).toBe(0)
        const approval_id = first.data.approval_request_id as string
        // Four-eyes: the admin who asked cannot decide; the second admin does.
        await realGovernance.decideActionApproval(
          approval_id,
          { decision: "approved", reason_code: "evidence_reviewed" },
          { type: "admin", id: reviewerId },
          { store_id: MK_A }
        )
        const r = await mpost(`/campaigns/${id}/activate`, { approval_id })
        expect(r.data).toMatchObject({
          outcome: "active",
          label: "SIMULATED",
          campaign: { status: "active" },
        })
        expect(adapters.mock_google_ads.providerCampaignCount).toBe(1)
        const reservations = await realGovernance.listReservations({
          idempotency_key: `camp:${id}:v1:attempt:2`,
        })
        expect(reservations).toEqual([
          expect.objectContaining({ state: "committed", amount_minor: 5000 }),
        ])
        expect((await mpost(`/campaigns/${id}/activate`)).data.outcome).toBe(
          "already_active"
        )
        expect((await mget(`/campaigns/${id}`, MK_B)).status).toBe(404)
        ev(
          `campaign ${id}: activation first refused approval_required, then activated with the bound approval, one provider campaign (mock), reservation committed at 5000; store B gets 404`
        )
      })

      step("B-12", ON.marketing, needs, async (ev) => {
        bindMarketing()
        const p = await plan("meta_ads", `link_${++seq}`)
        const bad = await mpost("/creatives", {
          plan_id: p.id,
          channel: "meta_ads",
          locale: "nl-NL",
          headline: "Rated 4.9/5 by 2,000 customers",
          body: "The best tote.",
          claims: [{ key: "waterproof", value: true }],
        })
        expect(bad.status).toBe(201)
        expect(bad.data.creative.status).toBe("draft")
        expect(
          bad.data.creative.check.findings.map((f: any) => f.code)
        ).toEqual(
          expect.arrayContaining([
            "claim_unknown_fact",
            "review_or_rating_claim",
            "superlative_claim",
          ])
        )
        expect(
          (
            await mpost(
              `/creatives/${bad.data.creative.id}/approve`,
              {},
              MK_A,
              reviewer
            )
          ).data.code
        ).toBe("claims_check_failed")
        const plain = await mpost("/creatives", {
          plan_id: p.id,
          channel: "meta_ads",
          locale: "de-DE",
          headline: "Leinentasche",
          body: "Aus Leinen.",
        })
        expect(plain.data.creative.status).toBe("checked")
        const self = await mpost(`/creatives/${plain.data.creative.id}/approve`)
        expect([self.status, self.data.code]).toEqual([
          403,
          "self_approval_forbidden",
        ])
        expect(
          (
            await mpost(
              `/creatives/${plain.data.creative.id}/approve`,
              {},
              MK_A,
              reviewer
            )
          ).data.creative.status
        ).toBe("approved")
        ev(
          "invented rating and unknown-fact claims blocked at approval; the author was refused 403 self_approval_forbidden; a second admin approved the clean creative"
        )
      })
    })

    // =================================================================
    // Store registry (AG-014-01)
    // =================================================================
    describe("store registry (AG-014-01)", () => {
      const needs = MISSING("store-registry", "AG-014-01")
      const spec = (name: string, over: Record<string, unknown> = {}) => ({
        name,
        brand: `${name} brand`,
        niche: "kitchen tools",
        markets: ["nl"],
        languages: ["nl-NL"],
        currencies: ["eur"],
        storefront_url: "http://localhost:8000",
        policy_refs: {
          terms: "terms-v1",
          privacy: "privacy-v1",
          returns: "returns-v1",
          imprint: "imprint-v1",
        },
        ...over,
      })
      async function provision(name: string, over = {}) {
        const r = await apost(ST, { spec: spec(name, over) })
        expect([r.status, r.data.code]).toEqual([201, undefined])
        return r.data as { store: any; profile: any }
      }

      step("B-13", ON.stores, needs, async (ev) => {
        const channels = () =>
          container
            .resolve(Modules.SALES_CHANNEL)
            .listSalesChannels({ name: "Simulation second store" })
        const preview = await apost(`${ST}/preview`, {
          spec: spec("Simulation second store"),
        })
        expect(preview.status).toBe(200)
        expect(preview.data.plan).toMatchObject({
          valid: true,
          already_provisioned: false,
          initial_status: "draft",
        })
        expect(await channels()).toHaveLength(0)
        const first = await provision("Simulation second store", {
          initial_status: "staging",
        })
        expect(first.store.status).toBe("staging")
        const id = first.store.store_id as string
        const again = await apost(ST, {
          spec: spec("Simulation second store", { initial_status: "staging" }),
        })
        expect([again.status, again.data.store.store_id]).toEqual([200, id])
        expect(await channels()).toHaveLength(1)
        const direct = await apost(`${ST}/${id}/status`, { to: "active" })
        expect([direct.status, direct.data.code]).toEqual([
          409,
          "activation_requires_governance",
        ])
        const denied = await apost(`${ST}/${id}/activate`, {
          idempotency_key: key("act"),
        })
        expect([denied.status, denied.data.code]).toEqual([
          403,
          "governance_denied",
        ])
        expect((await aget(`${ST}/${id}`)).data.store.status).toBe("staging")
        ev(
          `store ${id}: previewed without writes, provisioned once (second call idempotent), plain active refused, real governance denied store.activate, status stays staging`
        )
      })

      step("B-14", ON.stores, needs, async (ev) => {
        const a = await provision("Simulation report A")
        const b = await provision("Simulation report B", {
          markets: ["de"],
          languages: ["de-DE"],
        })
        const order = async (sales_channel_id: string, amount: number) =>
          (
            (await (container.resolve(Modules.ORDER) as any).createOrders({
              currency_code: "eur",
              sales_channel_id,
              items: [
                { title: "Simulated item", quantity: 1, unit_price: amount },
              ],
            } as any)) as any
          ).id as string
        const a1 = await order(a.profile.sales_channel_id, 10)
        await order(a.profile.sales_channel_id, 5)
        const b1 = await order(b.profile.sales_channel_id, 7)
        const listA = await aget(`${ST}/${a.store.store_id}/orders`)
        expect(listA.data.orders).toHaveLength(2)
        expect(listA.data.orders.map((o: any) => o.id)).not.toContain(b1)
        expect(
          (await aget(`${ST}/${a.store.store_id}/orders/${a1}`)).status
        ).toBe(200)
        const cross = await aget(`${ST}/${a.store.store_id}/orders/${b1}`)
        expect([cross.status, cross.data.code]).toEqual([
          404,
          "order_not_found",
        ])
        const report = await apost(`${ST}/report`, {
          store_ids: [a.store.store_id, b.store.store_id],
        })
        expect(report.status).toBe(200)
        expect(report.data.total).toMatchObject({
          amount_minor: 2200,
          currency: "eur",
          order_count: 3,
          stores: 2,
        })
        ev(
          "store A lists its 2 orders only, store B's order is 404 under store A, the cross-store report totals 3 orders and 2200 eur minor in one currency"
        )
      })
    })

    // =================================================================
    // Commerce CEO cycles (AG-011-02)
    // =================================================================
    describe("commerce CEO (AG-011-02)", () => {
      const needs = MISSING("commerce-ceo", "AG-011-02")
      const q = `store_id=${encodeURIComponent("")}`
      void q
      const cget = (p: string) =>
        aget(`${CEO}${p}${p.includes("?") ? "&" : "?"}store_id=${STORE_A}`)
      const cpost = (p: string, b: unknown = {}) =>
        apost(`${CEO}${p}?store_id=${STORE_A}`, b)

      step("B-15", ON.ceo, needs, async (ev) => {
        const c = await paidOrder()
        expect(
          (
            await cpost("/objectives", {
              key: "operations",
              targets: [
                { metric: "orders.count_24h", op: "min", value: 3 },
                { metric: "exceptions.high_open_count", op: "max", value: 0 },
              ],
            })
          ).status
        ).toBe(201)
        await container.resolve<any>(EXCEPTION_PORT_KEY).open({
          kind: "risk_review",
          severity: "high",
          store_id: STORE_A,
          order_id: c.order_id,
          subject_type: "order",
          subject_id: c.order_id,
          dedupe_key: `sim-b-ceo-${c.order_id}`,
          reason_code: "synthetic_test",
          evidence: {},
          responsible_role: "operations",
          recommended_action: "review",
          retry_eligible: false,
          approval_required: false,
        })
        const state = await cget("/state")
        expect(state.status).toBe(200)
        const orders = state.data.state.sources.find(
          (s: any) => s.source === "orders"
        )
        expect(orders.status).toBe("available")
        expect(orders.metrics["orders.count_24h"].value).toBeGreaterThanOrEqual(
          1
        )

        const cycle = await cpost("/cycles", {
          idempotency_key: "sim-b-cycle-0001",
        })
        expect(cycle.status).toBe(201)
        expect(cycle.data.cycle).toMatchObject({
          status: "completed",
          stop_reason: null,
        })
        const decisions = (
          await cget(`/decisions?cycle_id=${cycle.data.cycle.id}`)
        ).data.decisions as any[]
        const fin = decisions.find((d) => d.agent_id === "finance_monitor")
        expect(fin).toMatchObject({
          trigger: "objective_miss:exceptions.high_open_count",
          execution_status: "recorded",
        })
        expect(fin.expected_impact.label).toBe("estimated")
        expect(
          (await cpost("/cycles", { idempotency_key: "sim-b-cycle-0001" })).data
            .cycle.id
        ).toBe(cycle.data.cycle.id)
        // An approval the agents asked for exists in the real governance module.
        const asked = decisions.filter((d) => d.approval_id)
        for (const d of asked) {
          const approval = await realGovernance.getApproval(d.approval_id, {
            store_id: STORE_A,
          })
          expect(approval).toMatchObject({
            actor_type: "agent",
            decision: "pending",
            effect_mode: "simulation",
          })
        }
        // A store pause stops the next cycle before any step; lifting it lets cycles run.
        const pause = {
          scope: "store",
          target: STORE_A,
          reason: "owner_review",
        }
        expect((await apost("/admin/ac/governance/pauses", pause)).status).toBe(
          201
        )
        const paused = await cpost("/cycles", {
          idempotency_key: "sim-b-cycle-0002",
        })
        expect(paused.data.cycle).toMatchObject({
          status: "paused",
          stop_reason: "paused",
          steps_done: 0,
        })
        expect(
          (await apost("/admin/ac/governance/pauses/lift", pause)).status
        ).toBeLessThan(300)
        expect(
          (await cpost("/cycles", { idempotency_key: "sim-b-cycle-0003" })).data
            .cycle.status
        ).toBe("completed")
        ev(
          `state read orders available (>=1 order in 24h); cycle ${cycle.data.cycle.id} completed with ${decisions.length} decisions, ${asked.length} agent approvals pending in governance; same key returned the first cycle; store pause stopped a cycle at 0 steps, lifting resumed it`
        )
      })
    })
  },
})
