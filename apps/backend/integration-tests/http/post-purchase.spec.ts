import { asValue } from "@medusajs/framework/awilix"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv, signedEvent, TEST_ENV } from "../helpers"
import { STRIPE_WEBHOOK_PATH } from "../../src/api/guards/stripe-webhook"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../src/lib/ops/exception-port"
import {
  GOVERNANCE_PORT_KEY,
  type Authorization,
  type AuthorizeRequest,
  type GovernancePort,
} from "../../src/lib/ops/governance-port"
import type {
  ProviderLookup,
  ProviderOutcome,
} from "../../src/lib/post-purchase/refunds"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import {
  StripeRefundRefused,
  createStripeRefundExecutor,
  type StripeRefundExecutor,
  type StripeRefundRequest,
} from "../../src/modules/stripe-checkout/refund"
import { POST_PURCHASE_MODULE } from "../../src/modules/post-purchase"
import { assertSupplierSubmissionAllowed } from "../../src/workflows/post-purchase/flows"
import { reconcileFinanceWorkflow } from "../../src/workflows/finance/reconcile"
import {
  ORDER_PAYMENT_FACTS_KEY,
  REFUND_EXECUTOR_KEY,
  medusaOrderPayments,
} from "../../src/workflows/post-purchase/sources"

/**
 * Post-purchase admin API (commerce-operations.md 4.8; brief AG-009-03):
 * the real module, routes and workflows against real Medusa orders and
 * payments made with Medusa's built-in system payment provider
 * (`pp_system_default`: SIMULATED customer payments, real Medusa payment
 * data). Stripe is replaced at the governed method boundary by a scriptable
 * executor, so no network call is made; governance and exceptions are fake
 * ports bound in the app container (proving the bound ports are used); the
 * finance ledger is the real wave 1 module.
 */

applyTestEnv()
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "10000"
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
jest.setTimeout(240 * 1000)

const BASE = "/admin/ac/post-purchase"
const STORE_A = "sc_pp_store_a"
const STORE_B = "sc_pp_store_b"

type FakeApproval = {
  actor_id: string
  decided_by: string | null
  decision: string
}

class FakeGovernance implements GovernancePort {
  decision: "allow" | "deny" | "require_approval" = "allow"
  calls: AuthorizeRequest[] = []
  confirms: { key: string; status: string; amount_minor?: number }[] = []
  /** As the real module: an allow is stored per key and replayed on a repeat. */
  allows = new Set<string>()
  /** Read by the four-eyes check (SEC-0915-58), as the module's getApproval. */
  approvals = new Map<string, FakeApproval>([
    [
      "apr_fake_1",
      {
        actor_id: "user_other",
        decided_by: "user_approver",
        decision: "approved",
      },
    ],
  ])
  /** Runs inside authorize, e.g. to decide an approval concurrently. */
  onAuthorize: ((req: AuthorizeRequest) => void) | null = null
  async getApproval(id: string) {
    const a = this.approvals.get(id)
    if (!a) throw new Error("approval_not_found")
    return a
  }
  async authorize(req: AuthorizeRequest): Promise<Authorization> {
    this.calls.push(req)
    this.onAuthorize?.(req)
    if (this.decision === "allow" || this.allows.has(req.idempotency_key)) {
      this.allows.add(req.idempotency_key)
      return {
        decision: "allow",
        policy_version: "fake-v1",
        reservation_id: "res_1",
        ...(req.approval_id ? { approval_id: req.approval_id } : {}),
      }
    }
    if (this.decision === "deny")
      return {
        decision: "deny",
        policy_version: "fake-v1",
        reasons: ["paused"],
      }
    return {
      decision: "require_approval",
      policy_version: "fake-v1",
      reasons: ["level_3"],
      approval_request_id: "apr_fake_1",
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

/** SIMULATED Stripe TEST boundary: scripted answers, every call recorded. */
class FakeExecutor implements StripeRefundExecutor {
  next: (r: StripeRefundRequest) => ProviderOutcome = (r) => ({
    kind: "refund",
    refund: {
      id: `re_${r.refund_request_id.slice(-8)}_${r.attempt}`,
      status: "succeeded",
      amount_minor: r.amount_minor,
      currency: r.currency,
    },
  })
  lookupNext: ProviderLookup = { kind: "absent" }
  creates: { req: StripeRefundRequest; decision: string }[] = []
  lookups: { payment_intent_id: string; idempotency_key: string }[] = []
  async create(req: StripeRefundRequest, a: Authorization) {
    this.creates.push({ req, decision: a.decision })
    return this.next(req)
  }
  async lookup(ref: { payment_intent_id: string; idempotency_key: string }) {
    this.lookups.push(ref)
    return this.lookupNext
  }
}

/**
 * B132-02: an in-memory Stripe `refunds` API behind the REAL adapter
 * (createStripeRefundExecutor). Like Stripe it replays a request with a
 * seen idempotency key and lists refunds per PaymentIntent with metadata.
 * `fail` scripts the next create calls: an error thrown after or before
 * the refund is created (a lost answer or a refusal).
 */
type StripeFail = {
  type: string
  code?: string
  /** true = Stripe created the refund, then the answer was lost. */
  created: boolean
}
class FakeStripeRefunds {
  refunds: any[] = []
  creates: { key: string; amount: number }[] = []
  fail: StripeFail[] = []
  /** Status of the next created refunds (B134-09: "pending" refunds). */
  status = "succeeded"
  private byKey = new Map<string, any>()
  async create(params: any, opts: any) {
    const key = opts?.idempotencyKey as string
    this.creates.push({ key, amount: params.amount })
    const f = this.fail.shift()
    let refund = this.byKey.get(key)
    if (!refund && (!f || f.created)) {
      refund = {
        id: `re_fake${this.refunds.length + 1}`,
        object: "refund",
        amount: params.amount,
        currency: "eur",
        status: this.status,
        payment_intent: params.payment_intent,
        metadata: { ...params.metadata },
      }
      this.refunds.push(refund)
      this.byKey.set(key, refund)
    }
    if (f)
      throw Object.assign(new Error(f.type), { type: f.type, code: f.code })
    return refund
  }
  async list(params: any) {
    return {
      data: this.refunds.filter(
        (r) => r.payment_intent === params.payment_intent
      ),
      has_more: false,
    }
  }
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let adminId = ""
    const ok = { validateStatus: () => true }
    let governance = new FakeGovernance()
    let exceptions = new RecordingExceptionPort()
    let executor = new FakeExecutor()
    let keyN = 0
    const key = () => `http-key-${Date.now()}-${++keyN}`

    const get = (p: string, h = admin) =>
      api.get(`${BASE}${p}`, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(`${BASE}${p}`, b, { ...ok, ...h })

    function bind() {
      container.register(GOVERNANCE_PORT_KEY, asValue(governance))
      container.register(EXCEPTION_PORT_KEY, asValue(exceptions))
      container.register(REFUND_EXECUTOR_KEY, asValue(executor))
      // Real Medusa payment facts, reading the system provider's payments.
      // The system provider has no PaymentIntent, so a SIMULATED reference
      // stands in for the Stripe one.
      const medusa = medusaOrderPayments(container, {
        providers: ["pp_system_default"],
      })
      container.register(
        ORDER_PAYMENT_FACTS_KEY,
        asValue({
          read: async (id: string) => {
            const f = await medusa.read(id)
            if (!f) return f
            return {
              ...f,
              payments: f.payments.map((p) => ({
                ...p,
                provider_payment_ref:
                  p.provider_payment_ref ?? `pi_sim_${p.payment_id.slice(-10)}`,
              })),
            }
          },
        })
      )
    }

    beforeEach(async () => {
      container = getContainer()
      governance = new FakeGovernance()
      exceptions = new RecordingExceptionPort()
      executor = new FakeExecutor()
      bind()
      // Stores exist (contract 12; a store is a sales channel until store_profile).
      await container.resolve(Modules.SALES_CHANNEL).createSalesChannels([
        { id: STORE_A, name: "Post-purchase A" },
        { id: STORE_B, name: "Post-purchase B" },
      ] as never)
      const users = container.resolve(Modules.USER)
      const [user] = await users.listUsers({
        email: "post-purchase@example.test",
      })
      const u =
        user ??
        (await users.createUsers({ email: "post-purchase@example.test" }))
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
      adminId = u.id
      ghost = bearer("user_deleted")
      const k = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "post-purchase test key",
        type: "secret",
        created_by: u.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${k.token}:`).toString("base64")}`,
        },
      }
    })

    /** A Medusa order of a store with one line and a captured system-provider payment (major units). */
    async function paidOrder(
      store: string,
      capture: number,
      over: Record<string, unknown> = {}
    ) {
      const order: { id: string } = await (
        container.resolve(Modules.ORDER) as any
      ).createOrders({
        currency_code: "eur",
        sales_channel_id: store,
        email: `buyer-${Date.now()}-${++keyN}@example.test`,
        items: [
          { title: "Synthetic item", quantity: 2, unit_price: capture / 2 },
        ],
        shipping_address: { country_code: "nl" },
        billing_address: { country_code: "nl" },
        ...over,
      } as never)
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
      const full = await container
        .resolve(Modules.ORDER)
        .retrieveOrder(order.id, { relations: ["items"] })
      return { order_id: order.id, line_id: full.items![0].id }
    }

    const refundBody = (
      order_id: string,
      amount_minor: number,
      over: Record<string, unknown> = {}
    ) => ({
      store_id: STORE_A,
      order_id,
      amount_minor,
      currency: "eur",
      reason_code: "damaged",
      idempotency_key: key(),
      ...over,
    })

    describe("auth and validation", () => {
      it("decision routes reject API keys and deleted users with 403; reads accept API keys", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        for (const h of [apiKey, ghost]) {
          expect(
            (await post("/refunds", refundBody(order_id, 100), h)).status
          ).toBe(403)
          expect(
            (await post("/refunds/pprfd_x/execute", { store_id: STORE_A }, h))
              .status
          ).toBe(403)
          expect(
            (await post("/refunds/pprfd_x/reconcile", { store_id: STORE_A }, h))
              .status
          ).toBe(403)
          expect(
            (await post("/refunds/pprfd_x/cancel", { store_id: STORE_A }, h))
              .status
          ).toBe(403)
          expect(
            (await post("/refunds/pprfd_x/retry", { store_id: STORE_A }, h))
              .status
          ).toBe(403)
          expect(
            (
              await post(
                "/returns",
                {
                  store_id: STORE_A,
                  order_id,
                  lines: [],
                  reason_code: "other",
                  idempotency_key: key(),
                },
                h
              )
            ).status
          ).toBe(403)
          expect(
            (
              await post(
                "/returns/pprtn_x/decide",
                { store_id: STORE_A, decision: "reject", reason_code: "x" },
                h
              )
            ).status
          ).toBe(403)
          expect(
            (
              await post(
                "/returns/pprtn_x/transition",
                { store_id: STORE_A, to: "received", reason_code: "x" },
                h
              )
            ).status
          ).toBe(403)
          expect(
            (await post("/risk", { store_id: STORE_A, order_id }, h)).status
          ).toBe(403)
        }
        expect(executor.creates).toHaveLength(0)
        expect((await get(`/refunds?store_id=${STORE_A}`, apiKey)).status).toBe(
          200
        )
        expect((await get(`/returns?store_id=${STORE_A}`, apiKey)).status).toBe(
          200
        )
        expect((await get(`/risk?store_id=${STORE_A}`, apiKey)).status).toBe(
          200
        )
        expect(
          (await api.get(`${BASE}/refunds?store_id=${STORE_A}`, ok)).status
        ).toBe(401)
      })

      it("requires a store scope and strict bodies", async () => {
        expect((await get("/refunds")).data.code).toBe("invalid_request")
        expect((await post("/refunds", { store_id: STORE_A })).status).toBe(400)
        const { order_id } = await paidOrder(STORE_A, 50)
        expect((await post("/refunds", refundBody(order_id, 1.5))).status).toBe(
          400
        )
        expect(
          (await post("/refunds", refundBody(order_id, 100, { extra: true })))
            .status
        ).toBe(400)
        expect(
          (await post("/refunds/pprfd_x/bogus", { store_id: STORE_A })).status
        ).toBe(404)
        expect(
          (
            await post(
              "/refunds",
              refundBody(order_id, 100, { currency: "usd" })
            )
          ).data.code
        ).toBe("currency_unsupported")
        // An unknown store answers 404 store_not_found (contract 12).
        for (const res of [
          await get("/refunds?store_id=sc_pp_unknown"),
          await post(
            "/refunds",
            refundBody(order_id, 100, { store_id: "sc_pp_unknown" })
          ),
          await get("/returns?store_id=sc_pp_unknown"),
          await post("/risk", { store_id: "sc_pp_unknown", order_id }),
        ])
          expect(res.data).toMatchObject({ code: "store_not_found" })
        expect(executor.creates).toHaveLength(0)
      })
    })

    describe("refunds", () => {
      it("execute waits for the order's money lock: busy is 409 order_busy, then it runs (AG-015-12)", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const created = await post("/refunds", refundBody(order_id, 1_250))
        expect(created.status).toBe(201)
        const id = created.data.refund.id
        const locking = container.resolve(Modules.LOCKING) as any
        let release!: () => void
        const held = new Promise<void>((r) => (release = r))
        let holding!: () => void
        const taken = new Promise<void>((r) => (holding = r))
        const holder = locking.execute(`ac:order-money:${order_id}`, () => {
          holding()
          return held
        })
        await taken
        const previous = process.env.ORDER_LOCK_WAIT_SECONDS
        process.env.ORDER_LOCK_WAIT_SECONDS = "1"
        try {
          const busy = await post(`/refunds/${id}/execute`, {
            store_id: STORE_A,
          })
          expect(busy.status).toBe(409)
          expect(busy.data.code).toBe("order_busy")
          expect(executor.creates).toHaveLength(0)
        } finally {
          release()
          await holder
          if (previous === undefined) delete process.env.ORDER_LOCK_WAIT_SECONDS
          else process.env.ORDER_LOCK_WAIT_SECONDS = previous
        }
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.status).toBe(200)
        expect(ex.data).toMatchObject({ outcome: "succeeded" })
      })

      it("creates, executes through governance and Stripe TEST, books the ledger once", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const body = refundBody(order_id, 1_250)
        const created = await post("/refunds", body)
        expect(created.status).toBe(201)
        const id = created.data.refund.id
        expect(created.data.refund).toMatchObject({
          status: "requested",
          amount_minor: 1_250,
          provider_id: "pp_system_default",
        })
        const again = await post("/refunds", body)
        expect(again.status).toBe(200)
        expect(again.data.refund.id).toBe(id)
        expect(
          (await post("/refunds", refundBody(order_id, 3_751))).data
        ).toMatchObject({
          code: "refund_exceeds_captured",
          capacity_minor: 3_750,
        })

        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.status).toBe(200)
        expect(ex.data).toMatchObject({ attempt: 1, outcome: "succeeded" })
        expect(ex.data.refund).toMatchObject({
          status: "succeeded",
          attempt_state: "succeeded",
        })
        // Governance got the bound parameters.
        expect(governance.calls).toHaveLength(1)
        expect(governance.calls[0]).toMatchObject({
          action: "refund.execute",
          effect_mode: "simulation",
          store_id: STORE_A,
          market: "nl",
          amount_minor: 1_250,
          currency: "eur",
          resource: { type: "refund_request", id },
          idempotency_key: `refund:${id}:attempt:1:g1`,
          params: {
            refund_request_id: id,
            order_id,
            amount_minor: 1_250,
            currency: "eur",
            reason_code: "damaged",
          },
        })
        expect(
          Date.now() -
            Date.parse(governance.calls[0].data_observed_at as string)
        ).toBeLessThan(60_000)
        expect(governance.confirms).toEqual([
          {
            key: `refund:${id}:attempt:1:g1`,
            status: "succeeded",
            amount_minor: 1_250,
          },
        ])
        // Stripe got the attempt key, only once, with allow.
        expect(executor.creates).toHaveLength(1)
        expect(executor.creates[0]).toMatchObject({
          decision: "allow",
          req: {
            amount_minor: 1_250,
            currency: "eur",
            idempotency_key: `ac-refund:${id}:a1`,
            attempt: 1,
          },
        })
        expect(executor.creates[0].req.payment_intent_id).toMatch(/^pi_sim_/)
        // One ledger reference entry, linked from the refund.
        const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
        const { entries } = await ledger.listEntries({
          store_id: STORE_A,
          order_id,
        })
        expect(entries).toHaveLength(1)
        expect(entries[0]).toMatchObject({
          kind: "customer_refund_ref",
          amount_minor: -1_250,
          refund_request_id: id,
          // Stripe TEST money carries the stripe_test ledger source (contract 13).
          source: "stripe_test",
          source_ref: expect.stringMatching(/^stripe_test:re_/),
          status: "confirmed",
        })
        const detail = await get(`/refunds/${id}?store_id=${STORE_A}`)
        expect(detail.data.refund.ledger_entry_id).toBe(entries[0].id)
        expect(
          detail.data.refund.transitions.map((t: any) => t.to_status)
        ).toEqual([
          "requested",
          "awaiting_approval",
          "approved",
          "submitted",
          "succeeded",
        ])
        // A second execute or reconcile never sends again and never books twice.
        expect(
          (await post(`/refunds/${id}/execute`, { store_id: STORE_A })).data
            .code
        ).toBe("invalid_state")
        expect(
          (await post(`/refunds/${id}/reconcile`, { store_id: STORE_A })).status
        ).toBe(200)
        expect(executor.creates).toHaveLength(1)
        expect(
          (await ledger.listEntries({ store_id: STORE_A, order_id })).entries
        ).toHaveLength(1)
        // Supplier submission is allowed again: the refund is settled.
        await expect(
          assertSupplierSubmissionAllowed(container, {
            order_id,
            store_id: STORE_A,
          })
        ).resolves.toBeUndefined()
        // AG-009-08: a reconciliation run matches the refund against the
        // succeeded refund request (Medusa has no record of it); before, it
        // was flagged refund_ref_unmatched.
        const day = 24 * 60 * 60 * 1000
        const { result: recon } = await reconcileFinanceWorkflow(container).run(
          {
            input: {
              store_id: STORE_A,
              from: new Date(Date.now() - day).toISOString(),
              to: new Date(Date.now() + day).toISOString(),
              order_ids: [order_id],
              requested_by: "system_test",
              started_at: new Date().toISOString(),
            },
          }
        )
        expect(recon.run.summary).toMatchObject({
          provider_refund_check: "run",
        })
        const mine = recon.discrepancies.filter(
          (x: any) => x.order_id === order_id
        )
        expect(mine.filter((x: any) => /^refund/.test(x.code))).toEqual([])
        // Counter-check: a second ledger reference for the same refund is a
        // money-exact mismatch, not silently accepted.
        await ledger.record({
          store_id: STORE_A,
          order_id,
          refund_request_id: id,
          kind: "customer_refund_ref",
          amount_minor: -1,
          currency: "eur",
          status: "confirmed",
          source: "stripe_test",
          source_ref: entries[0].source_ref,
          idempotency_key: `test:extra:${id}`,
          occurred_at: new Date().toISOString(),
          recorded_by: "system_test",
        })
        const { result: recon2 } = await reconcileFinanceWorkflow(
          container
        ).run({
          input: {
            store_id: STORE_A,
            from: new Date(Date.now() - day).toISOString(),
            to: new Date(Date.now() + day).toISOString(),
            order_ids: [order_id],
            requested_by: "system_test",
            started_at: new Date().toISOString(),
          },
        })
        expect(
          recon2.discrepancies
            .filter(
              (x: any) => x.order_id === order_id && /^refund/.test(x.code)
            )
            .map((x: any) => [x.code, x.expected_minor, x.actual_minor])
        ).toEqual([["refund_ref_mismatch", 1_250, 1_251]])
      })

      it("governance require_approval, deny and an unbound port never reach Stripe", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 500))).data
          .refund.id
        governance.decision = "require_approval"
        const a = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(a.status).toBe(403)
        expect(a.data).toMatchObject({
          code: "approval_required",
          approval_request_id: "apr_fake_1",
        })
        expect(a.data.refund).toMatchObject({
          status: "awaiting_approval",
          approval_request_id: "apr_fake_1",
        })
        governance.decision = "deny"
        const d = await post(`/refunds/${id}/execute`, {
          store_id: STORE_A,
          approval_id: "apr_fake_1",
        })
        expect(d.status).toBe(403)
        expect(d.data.code).toBe("governance_denied")
        expect(governance.calls[1].approval_id).toBe("apr_fake_1")
        expect(exceptions.opened.map((e) => e.kind)).toEqual([
          "governance_denied",
        ])
        container.register(GOVERNANCE_PORT_KEY, asValue(null))
        const unbound = await post(`/refunds/${id}/execute`, {
          store_id: STORE_A,
        })
        expect(unbound.status).toBe(403)
        expect(unbound.data.reasons).toEqual(["governance_not_configured"])
        expect(executor.creates).toHaveLength(0)
        expect(governance.confirms).toHaveLength(0)
        // Supplier submission stays blocked while the refund is pending.
        await expect(
          assertSupplierSubmissionAllowed(container, {
            order_id,
            store_id: STORE_A,
          })
        ).rejects.toMatchObject({
          code: "supplier_submission_blocked",
          details: { reasons: ["refund_pending"] },
        })
        const c = await post(`/refunds/${id}/cancel`, {
          store_id: STORE_A,
          reason_code: "customer_withdrew",
        })
        expect(c.data.refund.status).toBe("cancelled")
      })

      it("an unknown Stripe answer stays submitted, is reconciled by lookup and never re-sent", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 700))).data
          .refund.id
        executor.next = () => ({ kind: "unknown", code: "stripe_no_answer" })
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.data).toMatchObject({
          outcome: "uncertain",
          refund: { status: "submitted" },
        })
        expect(governance.confirms).toHaveLength(0)
        expect(exceptions.opened.map((e) => [e.kind, e.subject_id])).toEqual([
          ["payment_uncertain", id],
        ])
        expect(
          (await post(`/refunds/${id}/execute`, { store_id: STORE_A })).data
            .code
        ).toBe("invalid_state")
        executor.lookupNext = { kind: "unknown", code: "stripe_no_answer" }
        expect(
          (await post(`/refunds/${id}/reconcile`, { store_id: STORE_A })).data
            .outcome
        ).toBe("uncertain")
        executor.lookupNext = {
          kind: "found",
          refund: {
            id: "re_found_1",
            status: "succeeded",
            amount_minor: 700,
            currency: "eur",
          },
        }
        const rec = await post(`/refunds/${id}/reconcile`, {
          store_id: STORE_A,
        })
        expect(rec.data).toMatchObject({
          outcome: "succeeded",
          refund: { status: "succeeded", provider_refund_id: "re_found_1" },
        })
        expect(executor.creates).toHaveLength(1)
        expect(executor.lookups).toEqual([
          {
            payment_intent_id: executor.creates[0].req.payment_intent_id,
            idempotency_key: `ac-refund:${id}:a1`,
          },
          {
            payment_intent_id: executor.creates[0].req.payment_intent_id,
            idempotency_key: `ac-refund:${id}:a1`,
          },
        ])
        expect(governance.confirms).toEqual([
          {
            key: `refund:${id}:attempt:1:g1`,
            status: "succeeded",
            amount_minor: 700,
          },
        ])
        const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
        expect(
          (await ledger.listEntries({ store_id: STORE_A, order_id })).entries
        ).toHaveLength(1)
      })

      it("a refused refund fails, opens an exception; a denied retry stays failed; an admin retry uses new keys", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 900))).data
          .refund.id
        executor.next = () => ({
          kind: "rejected",
          code: "stripe_charge_disputed",
        })
        // The failed confirm is lost first, and repeated by reconcile.
        const realConfirm = governance.confirm.bind(governance)
        governance.confirm = async () => {
          throw new Error("governance down")
        }
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.data).toMatchObject({
          outcome: "failed",
          refund: {
            status: "failed",
            outcome_code: "stripe_charge_disputed",
            governance_confirmed_at: null,
          },
        })
        expect(exceptions.opened.map((e) => e.kind)).toEqual(["refund_failed"])
        expect(
          (await post(`/refunds/${id}/execute`, { store_id: STORE_A })).data
            .code
        ).toBe("invalid_state")
        governance.confirm = realConfirm
        const rec = await post(`/refunds/${id}/reconcile`, {
          store_id: STORE_A,
        })
        expect(rec.data.refund.governance_confirmed_at).not.toBeNull()
        expect(governance.confirms).toEqual([
          { key: `refund:${id}:attempt:1:g1`, status: "failed" },
        ])
        // A denied retry leaves the request failed, not stuck in approved.
        governance.decision = "deny"
        expect(
          (await post(`/refunds/${id}/retry`, { store_id: STORE_A })).data.code
        ).toBe("governance_denied")
        expect(
          (await get(`/refunds/${id}?store_id=${STORE_A}`)).data.refund.status
        ).toBe("failed")
        governance.decision = "allow"
        executor.next = (r) => ({
          kind: "refund",
          refund: {
            id: "re_retry",
            status: "pending",
            amount_minor: r.amount_minor,
            currency: "eur",
          },
        })
        const ex2 = await post(`/refunds/${id}/retry`, { store_id: STORE_A })
        expect(ex2.data).toMatchObject({
          attempt: 2,
          outcome: "pending",
          refund: { status: "submitted" },
        })
        expect(executor.creates.map((c) => c.req.idempotency_key)).toEqual([
          `ac-refund:${id}:a1`,
          `ac-refund:${id}:a2`,
        ])
        // SEC-0915-57: every authorize call has its own key.
        expect(governance.calls.map((c) => c.idempotency_key)).toEqual([
          `refund:${id}:attempt:1:g1`,
          `refund:${id}:attempt:2:g2`,
          `refund:${id}:attempt:2:g3`,
        ])
        expect(
          (await post(`/refunds/${id}/retry`, { store_id: STORE_A })).data.code
        ).toBe("invalid_state")
      })

      it("a retry is refused while an earlier attempt may exist at Stripe (IR-W2-07 M1)", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        // A 429 after a timed-out client retry is not a refusal: uncertain.
        const a = (await post("/refunds", refundBody(order_id, 700))).data
          .refund.id
        executor.next = () => ({ kind: "unknown", code: "stripe_rate_limited" })
        expect(
          (await post(`/refunds/${a}/execute`, { store_id: STORE_A })).data
        ).toMatchObject({
          outcome: "uncertain",
          refund: { status: "submitted", outcome_code: "stripe_rate_limited" },
        })
        expect(
          (await post(`/refunds/${a}/retry`, { store_id: STORE_A })).data.code
        ).toBe("invalid_state")
        expect(governance.confirms).toHaveLength(0)

        // A refusal seen on a retried try: failed, but the first try created it.
        const b = (await post("/refunds", refundBody(order_id, 600))).data
          .refund.id
        executor.next = () => ({ kind: "rejected", code: "stripe_refused" })
        await post(`/refunds/${b}/execute`, { store_id: STORE_A })
        executor.lookupNext = { kind: "unknown", code: "stripe_no_answer" }
        expect(
          (await post(`/refunds/${b}/retry`, { store_id: STORE_A })).data
        ).toMatchObject({ code: "earlier_attempt_unchecked", attempt: 1 })
        executor.lookupNext = {
          kind: "found",
          refund: {
            id: "re_first_try",
            status: "succeeded",
            amount_minor: 600,
            currency: "eur",
          },
        }
        expect(
          (await post(`/refunds/${b}/retry`, { store_id: STORE_A })).data
        ).toMatchObject({ code: "earlier_attempt_found", attempt: 1 })
        expect(executor.lookups.slice(-1)[0]).toMatchObject({
          idempotency_key: `ac-refund:${b}:a1`,
        })
        expect(
          exceptions.opened.find(
            (e) => e.reason_code === "earlier_attempt_refund_found"
          )
        ).toMatchObject({
          kind: "reconciliation_discrepancy",
          severity: "critical",
          subject_id: b,
        })
        // Never re-sent, no new governance attempt, still failed.
        expect(executor.creates).toHaveLength(2)
        expect(
          governance.calls.filter((c) =>
            c.idempotency_key.startsWith(`refund:${b}:`)
          )
        ).toHaveLength(1)
        expect(
          (await get(`/refunds/${b}?store_id=${STORE_A}`)).data.refund.status
        ).toBe("failed")
        // A refund that ended failed at Stripe moved no money: retry goes on.
        executor.lookupNext = {
          kind: "found",
          refund: {
            id: "re_first_try",
            status: "failed",
            amount_minor: 600,
            currency: "eur",
          },
        }
        executor.next = new FakeExecutor().next
        expect(
          (await post(`/refunds/${b}/retry`, { store_id: STORE_A })).data
        ).toMatchObject({ attempt: 2, outcome: "succeeded" })
      })

      it("an allow followed by a refused submission releases the reservation (IR-W2-07 L1)", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const a = (await post("/refunds", refundBody(order_id, 3_000))).data
          .refund.id
        executor.next = () => ({ kind: "rejected", code: "stripe_refused" })
        await post(`/refunds/${a}/execute`, { store_id: STORE_A })
        // SEC-0915-56: the failed refund still holds its 3_000 of 5_000.
        expect(
          (await post("/refunds", refundBody(order_id, 2_500))).data.code
        ).toBe("refund_exceeds_captured")
        const b = await post("/refunds", refundBody(order_id, 2_000))
        expect(b.status).toBe(201)
        // 0.01 refunded at the provider meanwhile: the retry no longer fits.
        const facts = container.resolve(ORDER_PAYMENT_FACTS_KEY) as {
          read: (id: string) => Promise<any>
        }
        container.register(
          ORDER_PAYMENT_FACTS_KEY,
          asValue({
            read: async (id: string) => {
              const f = await facts.read(id)
              return {
                ...f,
                payments: f.payments.map((p: any) => ({
                  ...p,
                  provider_refunded_minor: p.provider_refunded_minor + 1,
                })),
              }
            },
          })
        )
        const retry = await post(`/refunds/${a}/retry`, { store_id: STORE_A })
        expect(retry.data).toMatchObject({
          code: "refund_exceeds_captured",
          capacity_minor: 2_999,
        })
        expect(governance.confirms).toEqual([
          { key: `refund:${a}:attempt:1:g1`, status: "failed" },
          { key: `refund:${a}:attempt:2:g2`, status: "failed" },
        ])
        expect(executor.creates).toHaveLength(1)
        // SEC-0915-57 PoC: the allow of attempt 2 is stored in governance and
        // its reservation released. After a pause, a retry must be evaluated
        // afresh, not get the stored allow back under the same key.
        expect(
          (
            await post(`/refunds/${b.data.refund.id}/cancel`, {
              store_id: STORE_A,
              reason_code: "customer_withdrew",
            })
          ).data.refund.status
        ).toBe("cancelled")
        bind()
        governance.decision = "deny" // e.g. a refunds pause meanwhile
        const paused = await post(`/refunds/${a}/retry`, { store_id: STORE_A })
        expect(paused.data.code).toBe("governance_denied")
        expect(governance.calls.slice(-1)[0].idempotency_key).toBe(
          `refund:${a}:attempt:2:g3`
        )
        expect(executor.creates).toHaveLength(1)
        expect(
          (await get(`/refunds/${a}?store_id=${STORE_A}`)).data.refund.status
        ).toBe("failed")
      })

      it("SEC-0915-56: a failed refund is cancelled only after every attempt was looked up", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const a = (await post("/refunds", refundBody(order_id, 4_000))).data
          .refund.id
        executor.next = () => ({ kind: "rejected", code: "stripe_refused" })
        await post(`/refunds/${a}/execute`, { store_id: STORE_A })
        // PoC: before the fix the failed 4_000 was free and a second 5_000
        // could pay out while the first attempt's Stripe refund may exist.
        expect(
          (await post("/refunds", refundBody(order_id, 5_000))).data.code
        ).toBe("refund_exceeds_captured")
        const cancel = () =>
          post(`/refunds/${a}/cancel`, {
            store_id: STORE_A,
            reason_code: "provider_checked",
          })
        executor.lookupNext = { kind: "unknown", code: "stripe_no_answer" }
        expect((await cancel()).data).toMatchObject({
          code: "earlier_attempt_unchecked",
          attempt: 1,
        })
        // Found pending at Stripe: blocked, never confirmed failed.
        executor.lookupNext = {
          kind: "found",
          refund: {
            id: "re_first_try",
            status: "pending",
            amount_minor: 4_000,
            currency: "eur",
          },
        }
        expect((await cancel()).data).toMatchObject({
          code: "earlier_attempt_found",
          attempt: 1,
        })
        expect(
          exceptions.opened.find(
            (e) => e.reason_code === "earlier_attempt_refund_found"
          )
        ).toMatchObject({ severity: "critical", subject_id: a })
        expect(
          (await get(`/refunds/${a}?store_id=${STORE_A}`)).data.refund.status
        ).toBe("failed")
        executor.lookupNext = { kind: "absent" }
        const ok = await cancel()
        expect(ok.data.refund.status).toBe("cancelled")
        expect(executor.lookups.slice(-1)[0]).toMatchObject({
          idempotency_key: `ac-refund:${a}:a1`,
        })
        // The rejection's outcome reached governance once, as failed.
        expect(governance.confirms).toEqual([
          { key: `refund:${a}:attempt:1:g1`, status: "failed" },
        ])
        expect(
          (await post("/refunds", refundBody(order_id, 5_000))).status
        ).toBe(201)
      })

      it("IR-W2-31 M2: a failed refund found succeeded at Stripe is resolved as succeeded, not cancelled", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const a = (await post("/refunds", refundBody(order_id, 4_000))).data
          .refund.id
        executor.next = () => ({ kind: "rejected", code: "stripe_refused" })
        // Governance was down: the failed outcome was never confirmed.
        const realConfirm = governance.confirm.bind(governance)
        governance.confirm = async () => {
          throw new Error("governance down")
        }
        await post(`/refunds/${a}/execute`, { store_id: STORE_A })
        governance.confirm = realConfirm
        executor.lookupNext = {
          kind: "found",
          refund: {
            id: "re_found_late",
            status: "succeeded",
            amount_minor: 4_000,
            currency: "eur",
          },
        }
        const res = await post(`/refunds/${a}/cancel`, {
          store_id: STORE_A,
          reason_code: "provider_checked",
        })
        expect(res.data.refund).toMatchObject({
          status: "succeeded",
          provider_refund_id: "re_found_late",
          outcome_code: "provider_found_a1",
        })
        expect(res.data.refund.ledger_entry_id).toBeTruthy()
        expect(res.data.refund.governance_confirmed_at).not.toBeNull()
        // Looked up before any confirm: governance got succeeded, never failed.
        expect(governance.confirms).toEqual([
          {
            key: `refund:${a}:attempt:1:g1`,
            status: "succeeded",
            amount_minor: 4_000,
          },
        ])
        const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
        expect(
          (await ledger.listEntries({ store_id: STORE_A, order_id })).entries
        ).toHaveLength(1)
        // Settled: no more cancel, and the amount stays committed.
        expect(
          (
            await post(`/refunds/${a}/cancel`, {
              store_id: STORE_A,
              reason_code: "provider_checked",
            })
          ).data.code
        ).toBe("invalid_transition")
        expect(
          (await post("/refunds", refundBody(order_id, 1_001))).data.code
        ).toBe("refund_exceeds_captured")

        // Already confirmed failed in governance: resolved and booked, and a
        // discrepancy asks an admin to correct the budget when confirm fails.
        const { order_id: o2 } = await paidOrder(STORE_A, 50)
        const b = (await post("/refunds", refundBody(o2, 900))).data.refund.id
        await post(`/refunds/${b}/execute`, { store_id: STORE_A })
        governance.confirm = async () => {
          throw new Error("confirm_conflict")
        }
        executor.lookupNext = {
          kind: "found",
          refund: {
            id: "re_found_b",
            status: "succeeded",
            amount_minor: 900,
            currency: "eur",
          },
        }
        const rb = await post(`/refunds/${b}/cancel`, {
          store_id: STORE_A,
          reason_code: "provider_checked",
        })
        governance.confirm = realConfirm
        expect(rb.data.refund.status).toBe("succeeded")
        expect(
          exceptions.opened.find(
            (e) => e.reason_code === "governance_budget_needs_correction"
          )
        ).toMatchObject({ subject_id: b, kind: "reconciliation_discrepancy" })
        // A found refund in another amount is not resolved.
        const { order_id: o3 } = await paidOrder(STORE_A, 50)
        const c = (await post("/refunds", refundBody(o3, 800))).data.refund.id
        await post(`/refunds/${c}/execute`, { store_id: STORE_A })
        executor.lookupNext = {
          kind: "found",
          refund: {
            id: "re_found_c",
            status: "succeeded",
            amount_minor: 700,
            currency: "eur",
          },
        }
        expect(
          (
            await post(`/refunds/${c}/cancel`, {
              store_id: STORE_A,
              reason_code: "provider_checked",
            })
          ).data.code
        ).toBe("earlier_attempt_found")
      })

      it("IR-W2-31 L3: a refund refused locally before sending is cancelled without a lookup", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const a = (await post("/refunds", refundBody(order_id, 600))).data
          .refund.id
        const realCreate = executor.create.bind(executor)
        executor.create = async () => {
          throw new StripeRefundRefused("stripe_not_configured")
        }
        const ex = await post(`/refunds/${a}/execute`, { store_id: STORE_A })
        expect(ex.data.refund).toMatchObject({
          status: "failed",
          outcome_code: "stripe_not_configured",
        })
        executor.create = realCreate
        executor.lookupNext = { kind: "unknown", code: "stripe_not_configured" }
        const before = executor.lookups.length
        const c = await post(`/refunds/${a}/cancel`, {
          store_id: STORE_A,
          reason_code: "stripe_off",
        })
        expect(c.data.refund.status).toBe("cancelled")
        expect(executor.lookups.length).toBe(before)
      })

      it("SEC-0915-58: a refund approval decided by its requester is refused", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 800))).data
          .refund.id
        // Self-approved: refused before governance consumes the approval.
        governance.approvals.set("apr_self", {
          actor_id: adminId,
          decided_by: adminId,
          decision: "approved",
        })
        const self = await post(`/refunds/${id}/execute`, {
          store_id: STORE_A,
          approval_id: "apr_self",
        })
        expect(self.status).toBe(403)
        expect(self.data.code).toBe("self_approval")
        expect(governance.calls).toHaveLength(0)
        // Decided by another admin, but governance's requester decided it.
        governance.approvals.set("apr_own", {
          actor_id: "user_agent_owner",
          decided_by: "user_agent_owner",
          decision: "approved",
        })
        expect(
          (
            await post(`/refunds/${id}/execute`, {
              store_id: STORE_A,
              approval_id: "apr_own",
            })
          ).data.code
        ).toBe("self_approval")
        // Pending when checked, decided by the requester during authorize:
        // refused after the allow, and the reservation is released.
        governance.approvals.set("apr_race", {
          actor_id: adminId,
          decided_by: null,
          decision: "pending",
        })
        governance.onAuthorize = () => {
          governance.approvals.set("apr_race", {
            actor_id: adminId,
            decided_by: adminId,
            decision: "approved",
          })
        }
        const race = await post(`/refunds/${id}/execute`, {
          store_id: STORE_A,
          approval_id: "apr_race",
        })
        expect(race.data.code).toBe("self_approval")
        expect(governance.confirms).toEqual([
          { key: governance.calls[0].idempotency_key, status: "failed" },
        ])
        governance.onAuthorize = null
        // A governance binding that cannot show the approval: fail closed.
        container.register(
          GOVERNANCE_PORT_KEY,
          asValue({
            authorize: governance.authorize.bind(governance),
            confirm: governance.confirm.bind(governance),
            isPaused: governance.isPaused.bind(governance),
          })
        )
        expect(
          (
            await post(`/refunds/${id}/execute`, {
              store_id: STORE_A,
              approval_id: "apr_fake_1",
            })
          ).data.code
        ).toBe("approval_unverifiable")
        bind()
        expect(executor.creates).toHaveLength(0)
        // Another admin's approval goes through.
        const good = await post(`/refunds/${id}/execute`, {
          store_id: STORE_A,
          approval_id: "apr_fake_1",
        })
        expect(good.data).toMatchObject({ attempt: 1, outcome: "succeeded" })
      })

      it("10 parallel refund requests over HTTP never exceed the captured amount", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const results = await Promise.all(
          Array.from({ length: 10 }, () =>
            post("/refunds", refundBody(order_id, 1_000))
          )
        )
        expect(results.filter((r) => r.status === 201)).toHaveLength(5)
        expect(
          results.filter((r) => r.data.code === "refund_exceeds_captured")
        ).toHaveLength(5)
      })

      it("store isolation: store B cannot see or act on store A's order or refund", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        expect(
          (
            await post(
              "/refunds",
              refundBody(order_id, 100, { store_id: STORE_B })
            )
          ).status
        ).toBe(404)
        const id = (await post("/refunds", refundBody(order_id, 100))).data
          .refund.id
        expect((await get(`/refunds/${id}?store_id=${STORE_B}`)).status).toBe(
          404
        )
        expect(
          (await post(`/refunds/${id}/execute`, { store_id: STORE_B })).status
        ).toBe(404)
        expect(
          (await post(`/refunds/${id}/cancel`, { store_id: STORE_B })).status
        ).toBe(404)
        expect(
          (await get(`/refunds?store_id=${STORE_B}&order_id=${order_id}`)).data
            .refunds
        ).toEqual([])
        expect(executor.creates).toHaveLength(0)
      })

      it("refuses orders without a captured payment", async () => {
        const order: { id: string } = await (
          container.resolve(Modules.ORDER) as any
        ).createOrders({
          currency_code: "eur",
          sales_channel_id: STORE_A,
        } as never)
        expect(
          (await post("/refunds", refundBody(order.id, 100))).data.code
        ).toBe("payment_not_captured")
        expect(
          (await post("/refunds", refundBody("order_missing", 100))).status
        ).toBe(404)
      })
    })

    describe("B132-02 Stripe refund failures through the real adapter", () => {
      let stripe: FakeStripeRefunds
      const ledgerCount = async (order_id: string) =>
        (
          await (container.resolve(FINANCE_LEDGER_MODULE) as any).listEntries({
            store_id: STORE_A,
            order_id,
          })
        ).entries.length
      beforeEach(() => {
        stripe = new FakeStripeRefunds()
        container.register(
          REFUND_EXECUTOR_KEY,
          asValue(
            createStripeRefundExecutor(
              { STRIPE_TEST_SECRET_KEY: "sk_" + "test_b13202fake" },
              { refunds: stripe as any }
            )
          )
        )
      })

      it("a 5xx after Stripe created the refund: uncertain, a second click sends nothing, reconcile by the same key books once", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 900))).data
          .refund.id
        stripe.fail = [{ type: "StripeAPIError", created: true }]
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.data).toMatchObject({
          outcome: "uncertain",
          refund: { status: "submitted" },
        })
        const again = await post(`/refunds/${id}/execute`, {
          store_id: STORE_A,
        })
        expect(again.status).toBe(409)
        const rec = await post(`/refunds/${id}/reconcile`, {
          store_id: STORE_A,
        })
        expect(rec.data).toMatchObject({
          outcome: "succeeded",
          refund: { status: "succeeded", provider_refund_id: "re_fake1" },
        })
        await post(`/refunds/${id}/reconcile`, { store_id: STORE_A })
        expect(stripe.creates.map((c) => c.key)).toEqual([`ac-refund:${id}:a1`])
        expect(stripe.refunds).toHaveLength(1)
        expect(await ledgerCount(order_id)).toBe(1)
      })

      it("a timeout before Stripe saw the request: failed after settle, the admin retry uses a new key, one refund in total", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 800))).data
          .refund.id
        stripe.fail = [{ type: "StripeConnectionError", created: false }]
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.data.outcome).toBe("uncertain")
        const rec = await post(`/refunds/${id}/reconcile`, {
          store_id: STORE_A,
        })
        expect(rec.data.refund.status).toBe("failed")
        const retry = await post(`/refunds/${id}/retry`, { store_id: STORE_A })
        expect([retry.status, retry.data.code]).toEqual([200, undefined])
        expect(retry.data).toMatchObject({
          attempt: 2,
          outcome: "succeeded",
          refund: { status: "succeeded" },
        })
        expect(stripe.creates.map((c) => c.key)).toEqual([
          `ac-refund:${id}:a1`,
          `ac-refund:${id}:a2`,
        ])
        expect(stripe.refunds).toHaveLength(1)
        expect(await ledgerCount(order_id)).toBe(1)
      })

      it("Stripe succeeded but recording the answer failed: the row stays submitted, reconcile finds the refund and books once", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 700))).data
          .refund.id
        const svc = container.resolve(POST_PURCHASE_MODULE) as any
        const spy = jest
          .spyOn(svc, "recordRefundOutcome")
          .mockRejectedValueOnce(new Error("db connection lost"))
        try {
          const ex = await post(`/refunds/${id}/execute`, {
            store_id: STORE_A,
          })
          expect(ex.status).toBeGreaterThanOrEqual(500)
        } finally {
          spy.mockRestore()
        }
        const row = await get(`/refunds/${id}?store_id=${STORE_A}`)
        expect(row.data.refund.status).toBe("submitted")
        expect(
          (await post(`/refunds/${id}/execute`, { store_id: STORE_A })).status
        ).toBe(409)
        const rec = await post(`/refunds/${id}/reconcile`, {
          store_id: STORE_A,
        })
        expect(rec.data.refund).toMatchObject({
          status: "succeeded",
          provider_refund_id: "re_fake1",
        })
        expect(rec.data.refund.ledger_entry_id).toMatch(/^fent_/)
        expect(stripe.creates).toHaveLength(1)
        expect(await ledgerCount(order_id)).toBe(1)
      })

      it("duplicate admin clicks: two parallel executes send one Stripe refund", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 500))).data
          .refund.id
        const res = await Promise.all([
          post(`/refunds/${id}/execute`, { store_id: STORE_A }),
          post(`/refunds/${id}/execute`, { store_id: STORE_A }),
        ])
        expect(res.map((r) => r.status).sort()).toEqual([200, 409])
        expect(
          (await post(`/refunds/${id}/execute`, { store_id: STORE_A })).status
        ).toBe(409)
        expect(stripe.creates).toHaveLength(1)
        expect(await ledgerCount(order_id)).toBe(1)
      })

      it("a refund over the captured money is refused at create and, when money was refunded elsewhere since, at execute before Stripe", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        expect(
          (await post("/refunds", refundBody(order_id, 5_001))).data.code
        ).toBe("refund_exceeds_captured")
        const id = (await post("/refunds", refundBody(order_id, 5_000))).data
          .refund.id
        // The payment was refunded 20 EUR outside this flow (Medusa / dashboard).
        const facts = container.resolve(ORDER_PAYMENT_FACTS_KEY) as any
        container.register(
          ORDER_PAYMENT_FACTS_KEY,
          asValue({
            read: async (oid: string) => {
              const f = await facts.read(oid)
              return (
                f && {
                  ...f,
                  payments: f.payments.map((p: any) => ({
                    ...p,
                    provider_refunded_minor: 2_000,
                  })),
                }
              )
            },
          })
        )
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.status).toBe(409)
        expect(ex.data.code).toBe("refund_exceeds_captured")
        expect(stripe.creates).toHaveLength(0)
        expect(await ledgerCount(order_id)).toBe(0)
      })
    })

    describe("B134-09 Stripe refund.failed webhook", () => {
      let stripe: FakeStripeRefunds
      const ledger = () => container.resolve(FINANCE_LEDGER_MODULE) as any
      const entries = async (order_id: string) =>
        (await ledger().listEntries({ store_id: STORE_A, order_id })).entries
      const net = async (order_id: string) =>
        (await entries(order_id)).reduce(
          (n: number, e: any) => n + Number(e.amount_minor),
          0
        )
      const webhook = (payload: string, header: string) =>
        api.post(STRIPE_WEBHOOK_PATH, payload, {
          ...ok,
          headers: {
            "content-type": "application/json",
            "stripe-signature": header,
          },
          transformRequest: [(d: unknown) => d],
        })
      /** A Stripe refund event for the fake's refund, as Stripe would send it. */
      const refundEvent = (
        type: string,
        refund: any,
        over: Record<string, unknown> = {},
        opts: { id?: string } = {}
      ) =>
        signedEvent(
          type,
          {
            ...refund,
            status: "failed",
            failure_reason: "expired_or_canceled_card",
            ...over,
          } as never,
          opts
        )
      const refundOf = async (id: string) =>
        (await get(`/refunds/${id}?store_id=${STORE_A}`)).data.refund
      const failedExceptions = (id: string) =>
        exceptions.opened.filter(
          (e) => e.kind === "refund_failed" && e.subject_id === id
        )

      beforeEach(() => {
        stripe = new FakeStripeRefunds()
        container.register(
          REFUND_EXECUTOR_KEY,
          asValue(
            createStripeRefundExecutor(
              { STRIPE_TEST_SECRET_KEY: "sk_" + "test_b13409fake" },
              { refunds: stripe as any }
            )
          )
        )
      })

      it("a booked refund that Stripe fails later is reversed once: failed, critical exception, reversing ledger entry; replays and the sibling event change nothing", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 900))).data
          .refund.id
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.data.refund.status).toBe("succeeded")
        const booked = ex.data.refund.ledger_entry_id
        expect(booked).toMatch(/^fent_/)
        expect(await net(order_id)).toBe(-900)

        // The bank refused the refund: Stripe now shows it failed.
        stripe.refunds[0].status = "failed"
        const ev = refundEvent("refund.failed", stripe.refunds[0])
        const res = await webhook(ev.payload, ev.header)
        expect(res.status).toBe(200)
        const r = await refundOf(id)
        expect(r).toMatchObject({
          status: "failed",
          attempt_state: "failed",
          outcome_code: "provider_refund_failed",
          provider_status: "failed",
          ledger_entry_id: null,
        })
        expect(
          r.transitions.some(
            (t: any) =>
              t.from_status === "succeeded" &&
              t.to_status === "failed" &&
              t.reason_code === "provider_refund_failed"
          )
        ).toBe(true)
        // Append-only: the entry stays, a correction brings it to zero.
        const list = await entries(order_id)
        expect(list).toHaveLength(2)
        expect(list.find((e: any) => e.id === booked).amount_minor).toBe(-900)
        expect(
          list.find((e: any) => e.corrects_entry_id === booked).amount_minor
        ).toBe(900)
        expect(await net(order_id)).toBe(0)
        expect(failedExceptions(id)).toEqual([
          expect.objectContaining({
            severity: "critical",
            reason_code: "provider_refund_failed",
          }),
        ])

        // Same event again (Stripe retry), then the sibling events in any order.
        expect((await webhook(ev.payload, ev.header)).data).toMatchObject({
          duplicate: true,
        })
        for (const type of ["charge.refund.updated", "refund.updated"]) {
          const sib = refundEvent(type, stripe.refunds[0])
          expect((await webhook(sib.payload, sib.header)).status).toBe(200)
        }
        expect(await entries(order_id)).toHaveLength(2)
        expect(await net(order_id)).toBe(0)
        expect(failedExceptions(id)).toHaveLength(1)
        expect((await refundOf(id)).status).toBe("failed")

        // The admin retries: a new attempt is booked under its own ledger key.
        const retry = await post(`/refunds/${id}/retry`, { store_id: STORE_A })
        expect([retry.status, retry.data.code]).toEqual([200, undefined])
        expect(retry.data).toMatchObject({
          attempt: 2,
          refund: { status: "succeeded" },
        })
        expect(retry.data.refund.ledger_entry_id).toMatch(/^fent_/)
        expect(retry.data.refund.ledger_entry_id).not.toBe(booked)
        expect(await net(order_id)).toBe(-900)
        // A late failure event of the FIRST refund changes nothing now.
        const late = refundEvent("refund.failed", stripe.refunds[0])
        expect((await webhook(late.payload, late.header)).status).toBe(200)
        expect((await refundOf(id)).status).toBe("succeeded")
        expect(await net(order_id)).toBe(-900)
      })

      it("a pending refund that fails is recorded failed, with no ledger entry", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 600))).data
          .refund.id
        stripe.status = "pending"
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.data.refund.status).toBe("submitted")
        const ev = refundEvent("charge.refund.updated", stripe.refunds[0])
        expect((await webhook(ev.payload, ev.header)).status).toBe(200)
        expect(await refundOf(id)).toMatchObject({
          status: "failed",
          outcome_code: "provider_failed",
          ledger_entry_id: null,
        })
        expect(await entries(order_id)).toHaveLength(0)
        expect(failedExceptions(id)).toHaveLength(1)
      })

      it("out of order: the failure arrives before the create answer was recorded; found by the refund's metadata", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 400))).data
          .refund.id
        stripe.status = "pending"
        stripe.fail = [{ type: "StripeAPIError", created: true }]
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.data.refund).toMatchObject({
          status: "submitted",
          provider_refund_id: null,
        })
        const ev = refundEvent("refund.failed", stripe.refunds[0])
        expect((await webhook(ev.payload, ev.header)).status).toBe(200)
        expect(await refundOf(id)).toMatchObject({
          status: "failed",
          provider_refund_id: stripe.refunds[0].id,
        })
        expect(await entries(order_id)).toHaveLength(0)
      })

      it("a refund we do not know, and a refund update that is not a failure, are acknowledged and change nothing", async () => {
        const stray = refundEvent("refund.failed", {
          id: "re_unknown1",
          object: "refund",
          amount: 100,
          currency: "eur",
          metadata: {},
        })
        expect((await webhook(stray.payload, stray.header)).status).toBe(200)
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 300))).data
          .refund.id
        await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        const ok2 = refundEvent("refund.updated", stripe.refunds[0], {
          status: "succeeded",
        })
        expect((await webhook(ok2.payload, ok2.header)).status).toBe(200)
        expect((await refundOf(id)).status).toBe("succeeded")
        expect(await net(order_id)).toBe(-300)
      })

      it("a ledger write failure answers 5xx; Stripe's redelivery finishes the reversal exactly once", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 500))).data
          .refund.id
        await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        const spy = jest
          .spyOn(ledger(), "correct")
          .mockRejectedValueOnce(new Error("db connection lost"))
        const ev = refundEvent("refund.failed", stripe.refunds[0])
        try {
          expect((await webhook(ev.payload, ev.header)).status).toBe(500)
        } finally {
          spy.mockRestore()
        }
        // Already failed and reported; the entry is not reversed yet.
        expect((await refundOf(id)).status).toBe("failed")
        expect(failedExceptions(id)).toHaveLength(1)
        expect(await net(order_id)).toBe(-500)
        // Stripe redelivers the same event (the claim was released).
        expect((await webhook(ev.payload, ev.header)).status).toBe(200)
        expect(await net(order_id)).toBe(0)
        expect((await refundOf(id)).ledger_entry_id).toBeNull()
        expect((await webhook(ev.payload, ev.header)).data.duplicate).toBe(true)
        expect(await entries(order_id)).toHaveLength(2)
        expect(failedExceptions(id)).toHaveLength(1)
      })

      // IR-W2-136 M1: the reversal must not depend on Stripe redelivering.
      const reversedWithLedgerDown = async (amount: number) => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, amount))).data
          .refund.id
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        const booked = ex.data.refund.ledger_entry_id as string
        const spy = jest
          .spyOn(ledger(), "correct")
          .mockRejectedValueOnce(new Error("db connection lost"))
        stripe.refunds[0].status = "failed"
        const ev = refundEvent("refund.failed", stripe.refunds[0])
        try {
          expect((await webhook(ev.payload, ev.header)).status).toBe(500)
        } finally {
          spy.mockRestore()
        }
        expect(await refundOf(id)).toMatchObject({
          status: "failed",
          ledger_entry_id: booked,
        })
        expect(await net(order_id)).toBe(-amount)
        return { order_id, id, booked, ev }
      }

      it("IR-W2-136 M1: an admin retry before Stripe redelivers writes the pending reversal first; the new attempt is booked on its own entry", async () => {
        const { order_id, id, booked, ev } = await reversedWithLedgerDown(700)
        stripe.status = "succeeded"
        const retry = await post(`/refunds/${id}/retry`, { store_id: STORE_A })
        expect([retry.status, retry.data.code]).toEqual([200, undefined])
        expect(retry.data.refund.status).toBe("succeeded")
        expect(retry.data.refund.ledger_entry_id).toMatch(/^fent_/)
        expect(retry.data.refund.ledger_entry_id).not.toBe(booked)
        const list = await entries(order_id)
        expect(list).toHaveLength(3)
        expect(
          list.find((e: any) => e.corrects_entry_id === booked).amount_minor
        ).toBe(700)
        expect(await net(order_id)).toBe(-700)
        // Stripe's late redelivery of the first failure changes nothing.
        expect((await webhook(ev.payload, ev.header)).status).toBe(200)
        expect(await entries(order_id)).toHaveLength(3)
        expect((await refundOf(id)).status).toBe("succeeded")
      })

      it("IR-W2-136 M1: a cancel before Stripe redelivers writes the pending reversal; the ledger nets to zero", async () => {
        const { order_id, id, booked } = await reversedWithLedgerDown(650)
        const c = await post(`/refunds/${id}/cancel`, {
          store_id: STORE_A,
          reason_code: "customer_withdrew",
        })
        expect([c.status, c.data.code]).toEqual([200, undefined])
        expect(c.data.refund).toMatchObject({
          status: "cancelled",
          ledger_entry_id: null,
        })
        const list = await entries(order_id)
        expect(list).toHaveLength(2)
        expect(
          list.find((e: any) => e.corrects_entry_id === booked).amount_minor
        ).toBe(650)
        expect(await net(order_id)).toBe(0)
      })

      it("IR-W2-136 M1: the reconcile sweep lists a pending reversal and finishes it without any Stripe event", async () => {
        const { order_id, id } = await reversedWithLedgerDown(450)
        const svc = container.resolve(POST_PURCHASE_MODULE) as any
        const listed = await svc.listRefundsToReconcile(100)
        expect(listed.map((r: any) => r.id)).toContain(id)
        const rec = await post(`/refunds/${id}/reconcile`, {
          store_id: STORE_A,
        })
        expect(rec.status).toBe(200)
        expect((await refundOf(id)).ledger_entry_id).toBeNull()
        expect(await net(order_id)).toBe(0)
        expect(
          (await svc.listRefundsToReconcile(100)).map((r: any) => r.id)
        ).not.toContain(id)
        // A second reconcile is a no-op.
        await post(`/refunds/${id}/reconcile`, { store_id: STORE_A })
        expect(await entries(order_id)).toHaveLength(2)
      })

      it("IR-W2-136 M1: retry and cancel refuse while the reversal cannot be written", async () => {
        const { id } = await reversedWithLedgerDown(350)
        const svc = container.resolve(POST_PURCHASE_MODULE) as any
        await expect(
          svc.cancelRefund({
            refund_request_id: id,
            store_id: STORE_A,
            reason_code: "customer_withdrew",
            actor: { type: "admin", id: "user_test" },
            checked_attempt: 1,
          })
        ).rejects.toMatchObject({ code: "ledger_reversal_pending" })
      })

      it("IR-W2-136 L1: a booking that loses the race with the reversal stays linked and is reversed by reconcile", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 300))).data
          .refund.id
        await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        stripe.refunds[0].status = "failed"
        const ev = refundEvent("refund.failed", stripe.refunds[0])
        expect((await webhook(ev.payload, ev.header)).status).toBe(200)
        expect(await net(order_id)).toBe(0)
        // A stale booking (it read the row while still succeeded) lands now.
        const late = await ledger().record({
          store_id: STORE_A,
          order_id,
          refund_request_id: id,
          kind: "customer_refund_ref",
          amount_minor: -300,
          currency: "eur",
          status: "confirmed",
          source: "stripe_test",
          source_ref: `stripe_test:${stripe.refunds[0].id}`,
          idempotency_key: `test-late-booking:${id}`,
          occurred_at: new Date().toISOString(),
          recorded_by: "post_purchase",
        })
        const svc = container.resolve(POST_PURCHASE_MODULE) as any
        await svc.markRefundBooked({
          refund_request_id: id,
          store_id: STORE_A,
          ledger_entry_id: late.entry.id,
        })
        expect(await net(order_id)).toBe(-300)
        await post(`/refunds/${id}/reconcile`, { store_id: STORE_A })
        expect(await net(order_id)).toBe(0)
        expect((await refundOf(id)).ledger_entry_id).toBeNull()
      })
    })

    describe("failure paths", () => {
      it("governance errors deny; executor refusals fail; executor errors are uncertain", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const mk = async (amount: number) =>
          (await post("/refunds", refundBody(order_id, amount))).data.refund.id
        const g = await mk(100)
        governance.authorize = async () => {
          throw new Error("down")
        }
        const denied = await post(`/refunds/${g}/execute`, {
          store_id: STORE_A,
        })
        expect(denied.data).toMatchObject({
          code: "governance_denied",
          reasons: ["governance_unavailable"],
        })
        governance = new FakeGovernance()
        bind()

        const refusedId = await mk(200)
        executor.create = async () => {
          throw new StripeRefundRefused("stripe_key_not_test")
        }
        const refused = await post(`/refunds/${refusedId}/execute`, {
          store_id: STORE_A,
        })
        expect(refused.data).toMatchObject({
          outcome: "failed",
          refund: { status: "failed", outcome_code: "stripe_key_not_test" },
        })

        const errId = await mk(300)
        executor.create = async () => {
          throw new Error("boom")
        }
        const err = await post(`/refunds/${errId}/execute`, {
          store_id: STORE_A,
        })
        expect(err.data).toMatchObject({
          outcome: "uncertain",
          refund: { status: "submitted", outcome_code: "executor_error" },
        })
        executor.lookup = async () => {
          throw new Error("boom")
        }
        expect(
          (await post(`/refunds/${errId}/reconcile`, { store_id: STORE_A }))
            .data.outcome
        ).toBe("uncertain")
        // Only a submitted (or booked) refund is reconciled.
        expect(
          (await post(`/refunds/${g}/reconcile`, { store_id: STORE_A })).data
            .code
        ).toBe("invalid_state")
      })

      it("a refund object in another amount is a mismatch: stays submitted, critical discrepancy", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 400))).data
          .refund.id
        executor.next = () => ({
          kind: "refund",
          refund: {
            id: "re_wrong",
            status: "succeeded",
            amount_minor: 399,
            currency: "eur",
          },
        })
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.data).toMatchObject({
          outcome: "mismatch",
          refund: { status: "submitted" },
        })
        expect(exceptions.opened[0]).toMatchObject({
          kind: "reconciliation_discrepancy",
          severity: "critical",
        })
        expect(governance.confirms).toEqual([
          { key: `refund:${id}:attempt:1:g1`, status: "uncertain" },
        ])
      })

      it("a ledger failure leaves the refund unbooked until reconcile books it once", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 600))).data
          .refund.id
        const real = container.resolve(FINANCE_LEDGER_MODULE)
        container.register(
          FINANCE_LEDGER_MODULE,
          asValue({
            record: async () => {
              throw new Error("ledger down")
            },
          })
        )
        const ex = await post(`/refunds/${id}/execute`, { store_id: STORE_A })
        expect(ex.data.refund).toMatchObject({
          status: "succeeded",
          ledger_entry_id: null,
        })
        container.register(FINANCE_LEDGER_MODULE, asValue(real))
        const rec = await post(`/refunds/${id}/reconcile`, {
          store_id: STORE_A,
        })
        expect(rec.data.refund.ledger_entry_id).toMatch(/^fent_/)
        expect(executor.creates).toHaveLength(1)
        expect(executor.lookups).toHaveLength(0)
      })

      it("works without an exception port (logged, state unchanged)", async () => {
        const { order_id } = await paidOrder(STORE_A, 50)
        const id = (await post("/refunds", refundBody(order_id, 100))).data
          .refund.id
        container.register(EXCEPTION_PORT_KEY, asValue(null))
        governance.decision = "deny"
        expect(
          (await post(`/refunds/${id}/execute`, { store_id: STORE_A })).data
            .code
        ).toBe("governance_denied")
        container.register(
          EXCEPTION_PORT_KEY,
          asValue({
            open: async () => {
              throw new Error("x")
            },
          })
        )
        expect(
          (await post(`/refunds/${id}/execute`, { store_id: STORE_A })).data
            .code
        ).toBe("governance_denied")
        expect(
          (await get(`/refunds/${id}?store_id=${STORE_A}`)).data.refund.status
        ).toBe("awaiting_approval")
      })

      it("refuses orders with two captured payments and invalid configuration", async () => {
        container.register(
          ORDER_PAYMENT_FACTS_KEY,
          asValue({
            read: async (order_id: string) => ({
              order_id,
              store_id: STORE_A,
              currency: "eur",
              status: "pending",
              canceled_at: null,
              market: "nl",
              delivered_at: null,
              lines: [],
              payments: ["pay_a", "pay_b"].map((payment_id) => ({
                payment_id,
                provider_id: "pp_system_default",
                provider_payment_ref: null,
                currency: "eur",
                captured_minor: 1_000,
                provider_refunded_minor: 0,
              })),
            }),
          })
        )
        expect(
          (await post("/refunds", refundBody("order_two_payments", 100))).data
            .code
        ).toBe("multiple_payments_unsupported")
        bind()
        const { order_id } = await paidOrder(STORE_A, 20)
        process.env.POST_PURCHASE_RISK_RULES = "{"
        try {
          expect(
            (await post("/risk", { store_id: STORE_A, order_id })).data.code
          ).toBe("risk_rules_invalid")
        } finally {
          delete process.env.POST_PURCHASE_RISK_RULES
        }
      })

      it("uses the store's configured return policy", async () => {
        const { order_id, line_id } = await paidOrder(STORE_A, 20)
        process.env.POST_PURCHASE_RETURN_POLICIES = JSON.stringify({
          [`${STORE_A}:nl`]: {
            window_days: 30,
            accepted_reasons: ["damaged"],
            supplier_return_required: false,
            supplier_requirements: {
              rma_required: false,
              ship_to_supplier: false,
              photo_evidence: true,
            },
          },
        })
        try {
          const r = await post("/returns", {
            store_id: STORE_A,
            order_id,
            lines: [{ order_line_id: line_id, quantity: 1 }],
            reason_code: "changed_mind",
            idempotency_key: key(),
          })
          expect(r.data.return_request).toMatchObject({
            policy_source: `${STORE_A}:nl`,
            supplier_return_required: false,
            evaluation: {
              reasons: ["delivery_unknown", "reason_not_accepted"],
              recommendation: "review",
            },
          })
        } finally {
          delete process.env.POST_PURCHASE_RETURN_POLICIES
        }
      })
    })

    describe("returns", () => {
      it("request, governed authorise, supplier RMA, receipt, linked refund, close", async () => {
        const { order_id, line_id } = await paidOrder(STORE_A, 40)
        const created = await post("/returns", {
          store_id: STORE_A,
          order_id,
          lines: [{ order_line_id: line_id, quantity: 1 }],
          reason_code: "damaged",
          idempotency_key: key(),
        })
        expect(created.status).toBe(201)
        const r = created.data.return_request
        expect(r).toMatchObject({
          status: "under_review",
          market: "nl",
          policy_source: "default",
          // No delivery evidence in Medusa: review, never an automatic reject.
          evaluation: {
            within_policy: false,
            reasons: ["delivery_unknown"],
            recommendation: "review",
            legal_rights: "not_decided_by_code",
          },
        })
        expect(
          (
            await post("/returns", {
              store_id: STORE_A,
              order_id,
              lines: [{ order_line_id: line_id, quantity: 3 }],
              reason_code: "damaged",
              idempotency_key: key(),
            })
          ).data.code
        ).toBe("quantity_exceeds_order")
        expect(
          (
            await post("/returns", {
              store_id: STORE_A,
              order_id,
              lines: [{ order_line_id: "line_other", quantity: 1 }],
              reason_code: "damaged",
              idempotency_key: key(),
            })
          ).data.code
        ).toBe("line_not_in_order")

        governance.decision = "require_approval"
        const needs = await post(`/returns/${r.id}/decide`, {
          store_id: STORE_A,
          decision: "authorise",
          reason_code: "checked",
        })
        expect(needs.data).toMatchObject({
          code: "approval_required",
          approval_request_id: "apr_fake_1",
        })
        governance.decision = "deny"
        expect(
          (
            await post(`/returns/${r.id}/decide`, {
              store_id: STORE_A,
              decision: "authorise",
              reason_code: "checked",
            })
          ).data.code
        ).toBe("governance_denied")
        governance.decision = "allow"
        // SEC-0915-58: the requester cannot approve their own return.
        governance.approvals.set("apr_self_return", {
          actor_id: adminId,
          decided_by: adminId,
          decision: "approved",
        })
        expect(
          (
            await post(`/returns/${r.id}/decide`, {
              store_id: STORE_A,
              decision: "authorise",
              reason_code: "checked",
              approval_id: "apr_self_return",
            })
          ).data.code
        ).toBe("self_approval")
        // Refused before authorize (IR-W2-31 L4): the approval is not consumed.
        expect(
          governance.calls.filter((c) => c.approval_id === "apr_self_return")
        ).toHaveLength(0)
        const auth = await post(`/returns/${r.id}/decide`, {
          store_id: STORE_A,
          decision: "authorise",
          reason_code: "checked",
          approval_id: "apr_fake_1",
        })
        expect(auth.data.return_request.status).toBe("authorised")
        expect(governance.calls[governance.calls.length - 1]).toMatchObject({
          action: "return.authorise",
          resource: { type: "return_request", id: r.id },
          approval_id: "apr_fake_1",
          params: { return_request_id: r.id, order_id },
        })
        const tr = (to: string, extra: Record<string, unknown> = {}) =>
          post(`/returns/${r.id}/transition`, {
            store_id: STORE_A,
            to,
            reason_code: "update",
            ...extra,
          })
        expect((await tr("in_transit")).data.code).toBe(
          "supplier_return_ref_required"
        )
        expect(
          (await tr("in_transit", { supplier_return_ref: "RMA-77" })).data
            .return_request.status
        ).toBe("in_transit")
        expect(
          (await tr("received", { evidence_ref: "scan:1" })).data.return_request
            .status
        ).toBe("received")
        const refund = await post(
          "/refunds",
          refundBody(order_id, 2_000, {
            return_request_id: r.id,
            reason_code: "customer_return",
          })
        )
        expect(refund.status).toBe(201)
        expect((await tr("closed")).data.code).toBe("invalid_state")
        await post(`/refunds/${refund.data.refund.id}/execute`, {
          store_id: STORE_A,
        })
        const closed = await tr("closed")
        expect(closed.data.return_request).toMatchObject({
          status: "closed",
          refund_request_id: refund.data.refund.id,
        })
        expect((await get(`/returns/${r.id}?store_id=${STORE_B}`)).status).toBe(
          404
        )
        const detail = await get(`/returns/${r.id}?store_id=${STORE_A}`)
        expect(
          detail.data.return_request.transitions.map((t: any) => t.to_status)
        ).toEqual([
          "requested",
          "under_review",
          "authorised",
          "in_transit",
          "received",
          "closed",
        ])
      })

      it("an admin rejects or escalates without governance", async () => {
        const { order_id, line_id } = await paidOrder(STORE_A, 40)
        const r = (
          await post("/returns", {
            store_id: STORE_A,
            order_id,
            lines: [{ order_line_id: line_id, quantity: 1 }],
            reason_code: "changed_mind",
            idempotency_key: key(),
          })
        ).data.return_request
        governance.decision = "deny"
        expect(
          (
            await post(`/returns/${r.id}/decide`, {
              store_id: STORE_A,
              decision: "escalate",
              reason_code: "legal_check",
            })
          ).data.return_request.status
        ).toBe("escalated")
        expect(
          (
            await post(`/returns/${r.id}/decide`, {
              store_id: STORE_A,
              decision: "reject",
              reason_code: "outside_policy",
            })
          ).data.return_request.status
        ).toBe("rejected")
        expect(governance.calls).toHaveLength(0)
      })
    })

    describe("risk screening", () => {
      it("screens a real order: mismatch and high value go to review with an exception", async () => {
        const { order_id } = await paidOrder(STORE_A, 900, {
          billing_address: { country_code: "be" },
        })
        const r = await post("/risk", { store_id: STORE_A, order_id })
        expect(r.status).toBe(201)
        expect(r.data.assessment).toMatchObject({
          order_id,
          decision: "risk_review",
          // B135-03: a first order of this value is also new_customer_high_value.
          reasons: [
            "new_customer_high_value",
            "address_mismatch",
            "high_value",
          ],
          facts: {
            order_total_minor: 90_000,
            billing_country: "BE",
            shipping_country: "NL",
            failed_payment_attempts: 0,
          },
        })
        expect(JSON.stringify(r.data.assessment)).not.toContain("example.test")
        expect(exceptions.opened).toHaveLength(1)
        expect(exceptions.opened[0]).toMatchObject({
          kind: "risk_review",
          subject_id: order_id,
          dedupe_key: `risk_review:${order_id}`,
        })
        expect(r.data.assessment.exception_id).toBe("exc_1")
        const again = await post("/risk", { store_id: STORE_A, order_id })
        expect(again.status).toBe(200)
        expect(exceptions.opened).toHaveLength(1)
        expect(
          (await post("/risk", { store_id: STORE_B, order_id })).status
        ).toBe(404)
        expect(
          (await get(`/risk?store_id=${STORE_A}&order_id=${order_id}`)).data
            .assessments
        ).toHaveLength(1)
      })

      it("a plain order passes", async () => {
        const { order_id } = await paidOrder(STORE_A, 20, {
          email: `solo-${Date.now()}@example.test`,
        })
        const r = await post("/risk", { store_id: STORE_A, order_id })
        expect(r.data.assessment).toMatchObject({
          decision: "pass",
          reasons: [],
          facts: { orders_in_window: 1 },
        })
        expect(exceptions.opened).toHaveLength(0)
      })
    })

    describe("supplier submission gate", () => {
      it("blocks a cancelled order", async () => {
        const { order_id } = await paidOrder(STORE_A, 20)
        await container.resolve(Modules.ORDER).cancel(order_id)
        await expect(
          assertSupplierSubmissionAllowed(container, {
            order_id,
            store_id: STORE_A,
          })
        ).rejects.toMatchObject({
          code: "supplier_submission_blocked",
          details: { reasons: ["order_cancelled"] },
        })
      })
    })
  },
})
