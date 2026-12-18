import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../../helpers"
import {
  GOVERNANCE_PORT_KEY,
  resolveGovernance,
} from "../../../src/lib/ops/governance-port"
import type GovernanceModuleService from "../../../src/modules/governance/service"
import { OPS_EXCEPTION_MODULE } from "../../../src/modules/ops-exception"
import { ORDER_ACCESS_MODULE } from "../../../src/modules/order-access"
import type OrderAccessModuleService from "../../../src/modules/order-access/service"

/**
 * AG-015-03b security review, HTTP proof-of-concept tests against the local
 * test server and database only
 * (docs/security/reviews/PROMPT-009-015-security-review.md).
 *
 * `it.failing` = an open finding (the test asserts the secure behaviour and
 * fails today); plain `it` = a protection that held. Synthetic data only.
 *
 * Run: TEST_TYPE=integration:http jest --runInBand \
 *   --testMatch '**' + '/integration-tests/http/security/*.spec.ts'
 * (the default http testMatch does not descend into security/; see SEC-0915-13).
 */

applyTestEnv()
process.env.GOVERNANCE_ADMIN_RATE_LIMIT = "1000"
process.env.FINANCE_ADMIN_RATE_LIMIT = "1000"
process.env.EXCEPTIONS_ADMIN_RATE_LIMIT = "1000"
process.env.SUPPORT_ADMIN_RATE_LIMIT = "1000"
process.env.AC_ENVIRONMENT = "test"
jest.setTimeout(240 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let admin2: { headers: Record<string, string> }
    let userId = ""
    const ok = { validateStatus: () => true }
    const post = (p: string, b: unknown, h = admin, extra = {}) =>
      api.post(p, b, { ...ok, headers: { ...h.headers, ...extra } })
    const get = (p: string, h = admin, extra = {}) =>
      api.get(p, { ...ok, headers: { ...h.headers, ...extra } })
    const gov = () =>
      container.resolve<GovernanceModuleService>(GOVERNANCE_PORT_KEY)
    let n = 0
    const key = (p: string) => `sec-${p}-${Date.now()}-${++n}`

    async function token(email: string) {
      const user = await container.resolve(Modules.USER).createUsers({ email })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [{ provider: "emailpass", entity_id: email }],
          app_metadata: { user_id: user.id },
        })
      const jwt = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      return { user, headers: { authorization: `Bearer ${jwt}` } }
    }

    beforeAll(async () => {
      container = getContainer()
      const a = await token("security-review-a@example.test")
      userId = a.user.id
      admin = { headers: a.headers }
      admin2 = {
        headers: (await token("security-review-b@example.test")).headers,
      }
    })

    describe("SEC-0915-01 an admin can approve their own approval request", () => {
      // Fixed by AG-011-01b (403 self_approval_forbidden): now a plain test.
      it("the requesting admin gets 403 when deciding their own request, and the approval cannot be used", async () => {
        const port = resolveGovernance(container)
        const req = {
          actor: { type: "admin" as const, id: userId },
          action: "supplier_order.cancel",
          store_id: "store_sec",
          market: "nl",
          resource: { type: "supplier_order", id: "so_sec_1" },
          effect_mode: "simulation" as const,
          params: { reason: "test" },
          idempotency_key: key("self"),
        }
        const first = await port.authorize(req)
        expect(first.decision).toBe("require_approval")
        const approvalId = (first as { approval_request_id: string })
          .approval_request_id
        const decided = await post(
          `/admin/ac/governance/approvals/${approvalId}/decide`,
          {
            decision: "approved",
            reason_code: "within_policy",
            store_id: "store_sec",
          }
        )
        // Before the fix: 200, and the follow-up authorize with approval_id was allow.
        if (decided.status === 200) {
          const second = await port.authorize({
            ...req,
            approval_id: approvalId,
            idempotency_key: key("self2"),
          })
          expect(second.decision).not.toBe("allow")
        }
        expect(decided.status).toBe(403)
        expect(decided.data).toMatchObject({
          code: "self_approval_forbidden",
        })
      })

      it("control: a second admin user may decide the request", async () => {
        const a = await gov().requestApproval(
          {
            action: "supplier_order.cancel",
            effect_mode: "simulation",
            store_id: "store_sec",
            resource: { type: "supplier_order", id: "so_sec_2" },
            params: {},
            reason_code: "approval_required",
          },
          { type: "admin", id: userId }
        )
        const r = await post(
          `/admin/ac/governance/approvals/${a.id}/decide`,
          {
            decision: "approved",
            reason_code: "within_policy",
            store_id: "store_sec",
          },
          admin2
        )
        expect(r.status).toBe(200)
      })
    })

    describe("SEC-0915-03 supplier submit omits data_observed_at, so real governance denies it as stale", () => {
      const submitShape = (over: Record<string, unknown> = {}) => ({
        // the request workflows/supplier-orders/flows.ts builds (lines ~264-285)
        actor: { type: "admin" as const, id: userId },
        action: "supplier_order.submit",
        store_id: "store_sec",
        // flows.ts sends lower case since the SEC-0915-04 fix; governance now
        // denies "NL" as invalid_request (AG-011-01b).
        market: "nl",
        supplier_id: "sup_sec",
        resource: { type: "supplier_order", id: `so_sec_${++n}` },
        effect_mode: "simulation" as const,
        amount_minor: 1200,
        currency: "eur",
        params: {
          supplier_order_id: "so_sec",
          connector_id: "sim",
          request_hash: "0".repeat(64),
          expected_cost_minor: 1200,
          currency: "eur",
        },
        risk: "high" as const,
        idempotency_key: key("submit"),
        ...over,
      })

      it.failing(
        "the flows.ts request shape is not denied for stale_data by the real governance module",
        async () => {
          const r = await resolveGovernance(container).authorize(submitShape())
          expect(r).not.toMatchObject({ reasons: ["stale_data"] })
        }
      )

      it("control: the same request with data_observed_at is allowed in simulation", async () => {
        const r = await resolveGovernance(container).authorize(
          submitShape({ data_observed_at: new Date().toISOString() })
        )
        expect(r.decision).toBe("allow")
      })
    })

    describe("SEC-0915-07 two maximal admin adjustments make the order's entry listing fail", () => {
      // Fixed in wave 2 (AG-009-02b): now a plain test.
      it("GET entries for the order still answers 200 with its entries", async () => {
        const order_id = `order_sec_${Date.now()}`
        for (const i of [1, 2]) {
          const w = await post("/admin/ac/finance/entries", {
            kind: "adjustment",
            store_id: "store_sec",
            order_id,
            amount_minor: Number.MAX_SAFE_INTEGER,
            currency: "eur",
            status: "confirmed",
            source_ref: `sec-overflow-${i}`,
            idempotency_key: key(`overflow-${i}`),
            occurred_at: new Date().toISOString(),
          })
          expect(w.status).toBe(201)
        }
        const r = await get(
          `/admin/ac/finance/entries?store_id=store_sec&order_id=${order_id}`
        )
        expect(r.status).toBe(200)
        expect(r.data.entries).toHaveLength(2)
      })
    })

    describe("SEC-0915-08 an exception marked approval_required is dismissed without any approval", () => {
      // Fixed in wave 2 (AG-009-02b): now a plain test.
      it("dismiss answers 403 approval_required", async () => {
        const svc = container.resolve(OPS_EXCEPTION_MODULE) as any
        const x = await svc.open({
          kind: "tracking_missing",
          severity: "high",
          store_id: "store_sec",
          subject_type: "shipment",
          subject_id: "shp_sec",
          reason_code: "no_tracking",
          evidence: {},
          responsible_role: "operations",
          recommended_action: "ask_supplier",
          retry_eligible: false,
          approval_required: true,
          dedupe_key: key("exc"),
        })
        const r = await post(`/admin/ac/exceptions/${x.id}/dismiss`, {
          store_id: "store_sec",
          note_code: "accepted_risk",
        })
        expect(r.status).toBe(403)
        expect(r.data.code).toBe("approval_required")
      })
    })

    describe("SEC-0915-06 after the identity lock, drafts still use the earlier verified order", () => {
      // Fixed in wave 2 (AG-010-01b): now a plain test.
      it("a case escalated as identity_uncertain gets no order facts in a new draft", async () => {
        const channel = (
          await container
            .resolve(Modules.SALES_CHANNEL)
            .createSalesChannels([{ name: "Security A" }])
        )[0]
        const store = channel.id
        const sp = (p: string, b: unknown = {}) =>
          post(`/admin/ac/support${p}`, b, admin, { "x-ac-store-id": store })
        // A guest order of the store with an access token, as checkout leaves it.
        const cart = await container
          .resolve(Modules.CART)
          .createCarts({ currency_code: "eur", sales_channel_id: store })
        const created = await container.resolve(Modules.ORDER).createOrders({
          currency_code: "eur",
          sales_channel_id: store,
          email: "guest@example.test",
          items: [{ title: "Synthetic item", quantity: 1, unit_price: 1000 }],
        })
        await container.resolve(ContainerRegistrationKeys.LINK).create({
          [Modules.ORDER]: { order_id: created.id },
          [Modules.CART]: { cart_id: cart.id },
        })
        const access = await container
          .resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
          .issueAccess(cart.id)
        const k = await sp("/knowledge", {
          key: "order_status_help",
          language: "en",
          body: "Orders are usually processed within two working days.",
          source: "test-policy",
          owner: "support-lead",
          effective_from: "2026-01-01T00:00:00Z",
        })
        expect(k.status).toBe(201)
        expect((await sp(`/knowledge/${k.data.item.id}/approve`)).status).toBe(
          200
        )
        const c = await sp("/cases", {
          language: "en",
          channel: "email",
          market: "nl",
          body: "Where is my order?",
        })
        const id = c.data.case.id
        await sp(`/cases/${id}/classify`)
        const good = await sp(`/cases/${id}/identity`, {
          order_ref: access.order_ref,
          token: access.access_token,
        })
        expect(good.data.verified).toBe(true)
        for (let i = 0; i < 3; i++) {
          await sp(`/cases/${id}/identity`, {
            order_ref: access.order_ref,
            token: "z".repeat(43),
          })
        }
        const locked = await sp(`/cases/${id}/identity`, {
          order_ref: access.order_ref,
          token: access.access_token,
        })
        expect(locked.status).toBe(409)
        const d = await sp(`/cases/${id}/drafts`)
        expect(d.status).toBe(201)
        expect(d.data.case.escalation_reasons).toContain("identity_uncertain")
        expect(
          d.data.message.evidence_refs.some((r: string) =>
            r.startsWith("order:")
          )
        ).toBe(false)
      })
    })

    describe("confirmed safe", () => {
      it("an approval authorises exactly one action: a second key with the same approval is not allowed", async () => {
        const port = resolveGovernance(container)
        const req = {
          actor: { type: "system" as const, id: "sec_job" },
          action: "supplier_order.cancel",
          store_id: "store_sec",
          market: "nl",
          resource: { type: "supplier_order", id: "so_sec_replay" },
          effect_mode: "simulation" as const,
          params: { reason: "replay" },
          idempotency_key: key("replay0"),
        }
        const first = await port.authorize(req)
        const approvalId = (first as { approval_request_id: string })
          .approval_request_id
        expect(
          (
            await post(`/admin/ac/governance/approvals/${approvalId}/decide`, {
              decision: "approved",
              reason_code: "within_policy",
              store_id: "store_sec",
            })
          ).status
        ).toBe(200)
        const use1 = await port.authorize({
          ...req,
          approval_id: approvalId,
          idempotency_key: key("replay1"),
        })
        expect(use1.decision).toBe("allow")
        const results = await Promise.all(
          [2, 3, 4].map((i) =>
            port.authorize({
              ...req,
              approval_id: approvalId,
              idempotency_key: key(`replay${i}`),
            })
          )
        )
        for (const r of results) expect(r.decision).not.toBe("allow")
        // a different payload cannot use a fresh approval either
        const other = await port.authorize({
          ...req,
          resource: { type: "supplier_order", id: "so_sec_other" },
          approval_id: approvalId,
          idempotency_key: key("replay5"),
        })
        expect(other.decision).not.toBe("allow")
      })

      it("finance CSV export never emits a formula-leading cell for admin-controlled refs", async () => {
        const w = await post("/admin/ac/finance/entries", {
          kind: "adjustment",
          store_id: "store_sec_csv",
          amount_minor: -5,
          currency: "eur",
          status: "confirmed",
          source_ref: "-cmd",
          idempotency_key: key("csv"),
          occurred_at: new Date().toISOString(),
        })
        expect(w.status).toBe(201)
        const r = await get(
          "/admin/ac/finance/entries.csv?store_id=store_sec_csv"
        )
        expect(r.status).toBe(200)
        for (const cell of String(r.data).split(/[,\n]/)) {
          expect(/^[=+\-@\t\r]/.test(cell) && !/^-?\d+$/.test(cell)).toBe(false)
        }
      })
    })
  },
})
