import { asValue } from "@medusajs/framework/awilix"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../../helpers"
import { ORDER_ACCESS_MODULE } from "../../../src/modules/order-access"
import type OrderAccessModuleService from "../../../src/modules/order-access/service"
import { signOrderLink } from "../../../src/lib/order-link"
import {
  MARKETING_MAILER_KEY,
  MockMailOutbox,
} from "../../../src/workflows/marketing-ops/sources"

/**
 * AG-015-48 adversarial pass on the wave 2c surfaces, against the local
 * Medusa test server and database: signed order-status links (AG-016-05),
 * customer self-service proofs and limits (AG-016-01/02), the newsletter
 * double opt-in, the support inbox and drafts, public cart and checkout
 * abuse, and the pricing and launch decision screens' routes.
 *
 * Every test states the SECURE outcome. `it.failing` = an open finding with
 * a SEC-0915-NN id (70 upward): Jest reports it as passing while the
 * weakness exists. Synthetic data only; mock mailer, no external call.
 */

applyTestEnv()
for (const k of ["SUPPORT", "PRICING", "STORES", "GOVERNANCE"])
  process.env[`${k}_ADMIN_RATE_LIMIT`] = "100000"
process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_STORE_PROOF_RATE_LIMIT = "1000"
process.env.STATUS_RATE_LIMIT = "1000"
process.env.STATUS_REF_RATE_LIMIT = "1000"
process.env.SUPPORT_ACK_TRANSPORT = "test"
process.env.TRUSTED_PROXY_HOPS = "1"
process.env.AC_ENVIRONMENT = "test"
process.env.MARKETING_CONSENT_HASH_KEY =
  "adversarial-2c-consent-hmac-" + "test-value"
// Synthetic 40-character secret, built by concatenation (never a real key).
const LINK_SECRET = "adv2c-order-link-" + "x".repeat(23)
const OTHER_SECRET = "adv2c-order-link-" + "y".repeat(23)
process.env.ORDER_LINK_SECRET = LINK_SECRET
jest.setTimeout(240 * 1000)

const SS = "/store/ac/self-service"
const CANCEL = `${SS}/cancel-request`
const LINES = `${SS}/order-lines`
const PRIVACY = `${SS}/privacy-request`
const SIGNUP = "/store/ac/marketing/consent/signup"
const CONFIRM = "/store/ac/marketing/consent/confirm"
const SUPPORT = "/admin/ac/support"
const NOT_FOUND = { code: "not_found", message: "Order not found" }

type Order = {
  id: string
  display_id: number
  ref: string
  token: string
  email: string
  cart: string
}

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let storeA = ""
    let storeB = ""
    let keyA = ""
    let keyB = ""
    let keyAB = ""
    let outbox: MockMailOutbox
    let order: Order
    let admin: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let seq = 0
    let ipSeq = 0
    const ok = { validateStatus: () => true }
    const nextIp = () => `203.0.113.${(++ipSeq % 250) + 1}`
    const now = () => Math.floor(Date.now() / 1000)
    const storeHeaders = (key: string, ip = nextIp()) => ({
      "x-publishable-api-key": key,
      "x-forwarded-for": ip,
    })
    const post = (path: string, body: unknown, key = keyA, ip = nextIp()) =>
      api.post(path, body, { ...ok, headers: storeHeaders(key, ip) })
    const status = (ref: string, token: string, key = keyA) =>
      api.get(`/store/ac/orders/${encodeURIComponent(ref)}/status`, {
        ...ok,
        headers: { ...storeHeaders(key), "x-ac-order-token": token },
      })
    const proof = (o: Order, over: Record<string, unknown> = {}) => ({
      display_id: o.display_id,
      email: o.email,
      ...over,
    })
    const pg = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
    const count = async (table: string, where: string, args: unknown[]) =>
      Number(
        (
          await pg().raw(
            `select count(*)::int as n from ${table} where ${where}`,
            args
          )
        ).rows[0].n
      )
    const bearer = (actor_id: string, auth_identity_id = "authid_test") => ({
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
    const adminPost = (
      path: string,
      body: unknown = {},
      store: string | null = storeA,
      auth = admin
    ) =>
      api.post(path, body, {
        ...ok,
        headers: {
          ...auth.headers,
          ...(store ? { "x-ac-store-id": store } : {}),
        },
      })
    const adminGet = (
      path: string,
      store: string | null = storeA,
      auth = admin
    ) =>
      api.get(path, {
        ...ok,
        headers: {
          ...auth.headers,
          ...(store ? { "x-ac-store-id": store } : {}),
        },
      })

    async function createKey(title: string, channels: string[]) {
      const { result } = await createApiKeysWorkflow(container).run({
        input: { api_keys: [{ title, type: "publishable", created_by: "" }] },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: result[0].id, add: channels },
      })
      return result[0].token
    }

    async function seedOrder(channel: string): Promise<Order> {
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: channel })
      const email = `adv2c${++seq}@example.test`
      const created = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: channel,
        email,
        items: [{ title: "Synthetic item", quantity: 2, unit_price: 1000 }],
      })
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: created.id },
        [Modules.CART]: { cart_id: cart.id },
      })
      const access = await container
        .resolve<OrderAccessModuleService>(ORDER_ACCESS_MODULE)
        .issueAccess(cart.id)
      const { data } = await container
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({
          entity: "order",
          fields: ["id", "display_id"],
          filters: { id: created.id },
        })
      return {
        id: created.id,
        display_id: Number((data[0] as any).display_id),
        ref: access.order_ref,
        token: access.access_token,
        email,
        cart: cart.id,
      }
    }

    const link = (ref: string, env: NodeJS.ProcessEnv = process.env) =>
      signOrderLink(ref, now(), env) as string

    beforeAll(async () => {
      container = getContainer()
      const channels = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Adv2c A" }, { name: "Adv2c B" }])
      storeA = channels[0].id
      storeB = channels[1].id
      keyA = await createKey("adv2c A", [storeA])
      keyB = await createKey("adv2c B", [storeB])
      keyAB = await createKey("adv2c AB", [storeA, storeB])
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "adv2c-admin@example.test" })
      admin = bearer(user.id)
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "adv2c secret key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
    })

    beforeEach(async () => {
      process.env.RATE_LIMIT_PREFIX = `${TEST_ENV.RATE_LIMIT_PREFIX}:adv2c:${++seq}`
      process.env.ORDER_LINK_SECRET = LINK_SECRET
      container = getContainer()
      outbox = new MockMailOutbox()
      container.register(MARKETING_MAILER_KEY, asValue(outbox))
      order = await seedOrder(storeA)
      // A real admin user, then deleted (soft): its JWT stays well signed.
      const users = container.resolve(Modules.USER)
      const g = await users.createUsers({
        email: `adv2c-ghost-${seq}@example.test`,
      })
      await users.deleteUsers([g.id])
      ghost = bearer(g.id)
    })

    // ============================================ signed order-status links

    describe("signed order-status links (AG-016-05)", () => {
      it("a valid link reads its own order's status (control)", async () => {
        const r = await status(order.ref, link(order.ref))
        expect(r.status).toBe(200)
      })

      it("a link of one order never opens another order", async () => {
        const other = await seedOrder(storeA)
        const r = await status(other.ref, link(order.ref))
        expect([r.status, r.data]).toEqual([404, NOT_FOUND])
      })

      it("an expired link is refused", async () => {
        const old = signOrderLink(order.ref, now() - 200, process.env, 100)!
        expect((await status(order.ref, old)).status).toBe(404)
      })

      it("a link whose expiry was pushed out (MAC kept) is refused", async () => {
        const [, exp, mac] = link(order.ref).split(".")
        const forged = `l1.${Number(exp) + 86_400 * 365}.${mac}`
        expect((await status(order.ref, forged)).status).toBe(404)
      })

      it("a link signed with another secret is refused", async () => {
        const env = { ...process.env, ORDER_LINK_SECRET: OTHER_SECRET }
        const forged = signOrderLink(order.ref, now(), env)!
        expect(forged).toMatch(/^l1\./)
        expect((await status(order.ref, forged)).status).toBe(404)
      })

      it("without a (long enough) secret no link verifies: fail closed", async () => {
        const good = link(order.ref)
        process.env.ORDER_LINK_SECRET = "short-" + "secret"
        expect((await status(order.ref, good)).status).toBe(404)
        delete process.env.ORDER_LINK_SECRET
        expect((await status(order.ref, good)).status).toBe(404)
      })

      it("malformed and oversize link tokens answer 404, never 500", async () => {
        const [, exp, mac] = link(order.ref).split(".")
        const tokens = [
          "l1.",
          `l1.${exp}`,
          `l1.${exp}.`,
          `l1.-1.${mac}`,
          `l1.${"9".repeat(13)}.${mac}`,
          `l1.${exp}.${mac}=`,
          `l1.${exp}.${mac.slice(0, -1)}`,
          `l1.${exp}.${mac}`.toUpperCase(),
          `l1.${exp}.${mac}${"A".repeat(200)}`,
          `l1.${exp}.${mac.slice(0, -1)}é`,
          `l1.0x${Number(exp).toString(16)}.${mac}`,
        ]
        for (const t of tokens) {
          const r = await status(order.ref, t)
          expect([t, r.status]).toEqual([t, 404])
        }
      })

      // SEC-0915-72 (Low): the status route never compares the order's store
      // with the publishable key's. Holding the token is still required, so
      // this only lets one storefront show another store's order.
      it.failing(
        "SEC-0915-72 another store's key cannot read the order, even with a valid link",
        async () => {
          const r = await status(order.ref, link(order.ref), keyB)
          expect(r.status).toBe(404)
        }
      )

      it("a link proves the order for self-service, but only with the order's e-mail, display id and store", async () => {
        const other = await seedOrder(storeA)
        const t = link(order.ref)
        const bad = [
          await post(CANCEL, {
            order: proof(order, {
              email: "someone.else@example.test",
              order_ref: order.ref,
              token: t,
            }),
          }),
          await post(CANCEL, {
            order: proof(other, { order_ref: order.ref, token: t }),
          }),
          await post(
            CANCEL,
            { order: proof(order, { order_ref: order.ref, token: t }) },
            keyB
          ),
          await post(CANCEL, {
            order: proof(order, {
              order_ref: order.ref,
              token: signOrderLink(order.ref, now() - 200, process.env, 100),
            }),
          }),
        ]
        for (const r of bad)
          expect([r.status, r.data]).toEqual([404, NOT_FOUND])
        expect(
          await count("order_ops", "order_id in (?, ?)", [order.id, other.id])
        ).toBe(0)
        const good = await post(CANCEL, {
          order: proof(order, { order_ref: order.ref, token: t }),
        })
        expect(good.status).toBe(202)
        expect(good.data).toEqual({ status: "cancellation_requested" })
      })
    })

    // ======================================================= self-service

    describe("self-service proofs and limits", () => {
      afterEach(() => {
        process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
        process.env.SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT = "1000"
        process.env.SELF_SERVICE_STORE_PROOF_RATE_LIMIT = "1000"
        process.env.SELF_SERVICE_ORDER_RATE_LIMIT = "1000"
        process.env.TRUSTED_PROXY_HOPS = "1"
      })

      it("SEC-0915-70 exhausting the store's proof budget does not lock out a customer with the token", async () => {
        process.env.SELF_SERVICE_STORE_PROOF_RATE_LIMIT = "5"
        for (let i = 0; i < 5; i++)
          await post(CANCEL, {
            order: { display_id: 90_000 + i, email: `spray${i}@example.test` },
          })
        const emailOnly = await post(CANCEL, { order: proof(order) })
        expect(emailOnly.status).toBe(429)
        const withToken = await post(CANCEL, {
          order: proof(order, { order_ref: order.ref, token: order.token }),
        })
        expect(withToken.status).toBe(202)
      })

      it("SEC-0915-71 spamming a known address does not lock its owner (with the token) out", async () => {
        process.env.SELF_SERVICE_PROOF_EMAIL_RATE_LIMIT = "3"
        for (let i = 0; i < 4; i++)
          await post(CANCEL, {
            order: { display_id: 80_000 + i, email: order.email },
          })
        expect((await post(CANCEL, { order: proof(order) })).status).toBe(429)
        const withLink = await post(LINES, {
          order: proof(order, {
            order_ref: order.ref,
            token: link(order.ref),
          }),
        })
        expect(withLink.status).toBe(200)
        // A wrong token counts like no token.
        const wrong = await post(CANCEL, {
          order: proof(order, { order_ref: order.ref, token: "x".repeat(40) }),
        })
        expect(wrong.status).toBe(429)
      })

      it("rotating the entries before the trusted proxy's own does not reset the per-IP limit", async () => {
        process.env.SELF_SERVICE_IP_RATE_LIMIT = "3"
        const codes: number[] = []
        for (let i = 0; i < 6; i++)
          codes.push(
            (
              await post(
                CANCEL,
                { order: proof(order, { display_id: 70_000 + i }) },
                keyA,
                `198.18.${i}.9, 192.0.2.77`
              )
            ).status
          )
        expect(codes.slice(3)).toEqual([429, 429, 429])
      })

      it("rotating IPv6 addresses inside one /64 does not reset the per-IP limit", async () => {
        process.env.SELF_SERVICE_IP_RATE_LIMIT = "3"
        const codes: number[] = []
        for (let i = 0; i < 6; i++)
          codes.push(
            (
              await post(
                CANCEL,
                { order: proof(order, { display_id: 60_000 + i }) },
                keyA,
                `2001:db8:48:1::${i + 1}`
              )
            ).status
          )
        expect(codes.slice(3)).toEqual([429, 429, 429])
      })

      it("type confusion, extra keys and prototype keys answer 400, never 500, and record nothing", async () => {
        const bodies: unknown[] = [
          {
            order: { display_id: String(order.display_id), email: order.email },
          },
          { order: { display_id: order.display_id, email: [order.email] } },
          { order: { display_id: order.display_id + 0.5, email: order.email } },
          { order: { display_id: -1, email: order.email } },
          { order: { ...proof(order), order_ref: order.ref } },
          { order: { ...proof(order), token: order.token } },
          { order: { ...proof(order), is_admin: true } },
          { order: proof(order), reason: "refund_now" },
          {
            order: {
              ...proof(order),
              order_ref: order.ref,
              token: "t".repeat(257),
            },
          },
          { order: proof(order, { email: `${order.email}\u0000` }) },
          [proof(order)],
          "order",
        ]
        for (const b of bodies) {
          const r = await post(CANCEL, b)
          expect([JSON.stringify(b).slice(0, 60), r.status]).toEqual([
            JSON.stringify(b).slice(0, 60),
            400,
          ])
        }
        expect(await count("order_ops", "order_id = ?", [order.id])).toBe(0)
        expect(await count("support_case", "store_id = ?", [storeA])).toBe(0)
        // A "__proto__" key cannot smuggle a token identity in: the proof
        // stays an e-mail-only proof (support case, fulfilment not parked).
        const proto = JSON.parse(
          `{"order":{"display_id":${order.display_id},"email":"${order.email}","__proto__":{"identity":"order_token","order_ref":"${order.ref}"}}}`
        )
        const r = await post(CANCEL, proto)
        expect([400, 202]).toContain(r.status)
        if (r.status === 202) expect(r.data).toEqual({ status: "received" })
        expect(await count("order_ops", "order_id = ?", [order.id])).toBe(0)
      })

      it("an oversize body is refused before any work (413 or 400)", async () => {
        const r = await post(CANCEL, {
          order: proof(order),
          reason: "other",
          pad: "p".repeat(64 * 1024),
        })
        expect([400, 413]).toContain(r.status)
      })

      it("a key of two stores is refused on every self-service route", async () => {
        for (const path of [CANCEL, LINES, PRIVACY, SIGNUP]) {
          const r = await post(path, { order: proof(order) }, keyAB)
          expect([path, r.status, r.data?.code]).toEqual([
            path,
            400,
            "store_scope_required",
          ])
        }
      })

      it("order lines: another order's token in the same store is a 404", async () => {
        const other = await seedOrder(storeA)
        const r = await post(LINES, {
          order: proof(order, { order_ref: other.ref, token: other.token }),
        })
        expect([r.status, r.data]).toEqual([404, NOT_FOUND])
      })

      it("privacy request: no oracle between a customer's address and an unknown one", async () => {
        const a = await post(PRIVACY, {
          kind: "access",
          email: order.email,
          language: "en",
        })
        const b = await post(PRIVACY, {
          kind: "access",
          email: `nobody${seq}@example.test`,
          language: "en",
        })
        expect([a.status, a.data]).toEqual([202, { status: "received" }])
        expect([b.status, b.data]).toEqual([a.status, a.data])
      })

      it("privacy request: another store's order token never verifies the requester", async () => {
        const other = await seedOrder(storeB)
        const r = await post(PRIVACY, {
          kind: "deletion",
          email: other.email,
          language: "en",
          order_ref: other.ref,
          token: other.token,
        })
        expect(r.status).toBe(202)
        expect(
          await count(
            "privacy_request",
            "store_id = ? and identity_state = 'verified_order_token'",
            [storeA]
          )
        ).toBe(0)
        expect(await count("privacy_request", "store_id = ?", [storeA])).toBe(1)
      })
    })

    // ========================================================= newsletter

    describe("newsletter double opt-in", () => {
      afterEach(() => {
        process.env.CONSENT_CONFIRM_RATE_LIMIT = "20"
      })

      it("guessing confirmation tokens is limited per client IP, and a correct one after the limit is refused too", async () => {
        process.env.CONSENT_CONFIRM_RATE_LIMIT = "3"
        const email = `news-adv${seq}@example.test`
        expect((await post(SIGNUP, { email })).status).toBe(202)
        const mail = outbox.sent[0]
        const good = {
          store_id: storeA,
          subject_key: mail.subject_key,
          token: mail.confirmation_token,
        }
        const ip = "192.0.2.150"
        const codes: number[] = []
        for (let i = 0; i < 4; i++)
          codes.push(
            (
              await post(
                CONFIRM,
                { ...good, token: `guess-${i}-${"g".repeat(20)}` },
                keyA,
                ip
              )
            ).status
          )
        expect(codes).toEqual([400, 400, 400, 429])
        expect((await post(CONFIRM, good, keyA, ip)).status).toBe(429)
      })

      it("a sign-up never echoes the address, a subject key or a token", async () => {
        const email = `echo${seq}@example.test`
        const r = await post(SIGNUP, { email })
        const text = JSON.stringify(r.data)
        expect(text).not.toContain(email)
        expect(text).not.toContain(outbox.sent[0].confirmation_token)
        expect(text).not.toContain(outbox.sent[0].subject_key)
      })
    })

    // ================================================== support inbox

    describe("support inbox and drafts", () => {
      const newCase = async (store = storeA) => {
        const r = await adminPost(
          `${SUPPORT}/cases`,
          {
            language: "en",
            channel: "email",
            market: "nl",
            body: "Where is my parcel? Synthetic question.",
          },
          store
        )
        expect(r.status).toBe(201)
        return r.data.case.id as string
      }
      const manualDraft = (id: string, store = storeA, auth = admin) =>
        adminPost(
          `${SUPPORT}/cases/${id}/drafts/manual`,
          { body: "Synthetic manual answer." },
          store,
          auth
        )

      it("a deleted admin user (well-signed JWT) cannot write, approve or close", async () => {
        const id = await newCase()
        const d = await manualDraft(id)
        expect(d.status).toBe(201)
        const mid = d.data.message.id
        for (const [path, body] of [
          [`${SUPPORT}/cases/${id}/drafts/manual`, { body: "x" }],
          [`${SUPPORT}/cases/${id}/drafts/${mid}/approve`, {}],
          [`${SUPPORT}/cases/${id}/drafts/${mid}/reject`, { reason: "other" }],
          [`${SUPPORT}/cases/${id}/close`, {}],
          [`${SUPPORT}/cases/${id}/resolve`, {}],
        ] as const) {
          const r = await adminPost(path, body, storeA, ghost)
          expect([path, r.status]).toEqual([path, 403])
        }
      })

      it("a secret API key cannot write a manual draft (a person's words)", async () => {
        const id = await newCase()
        expect((await manualDraft(id, storeA, apiKey)).status).toBe(403)
      })

      it("a draft is approved only through its own case: another case's path is refused", async () => {
        const a = await newCase()
        const b = await newCase()
        const d = await manualDraft(a)
        const mid = d.data.message.id
        const r = await adminPost(`${SUPPORT}/cases/${b}/drafts/${mid}/approve`)
        expect([404, 409]).toContain(r.status)
        const r2 = await adminPost(
          `${SUPPORT}/cases/${b}/drafts/${mid}/reject`,
          { reason: "other" }
        )
        expect([404, 409]).toContain(r2.status)
        const msgs = (await adminGet(`${SUPPORT}/cases/${a}`)).data.case
          .messages as any[]
        expect(msgs.find((m) => m.id === mid)?.direction).toBe("outbound_draft")
      })

      it("store B cannot read, draft, approve or close store A's case", async () => {
        const id = await newCase()
        const d = await manualDraft(id)
        const mid = d.data.message.id
        expect((await adminGet(`${SUPPORT}/cases/${id}`, storeB)).status).toBe(
          404
        )
        expect((await manualDraft(id, storeB)).status).toBe(404)
        expect(
          (
            await adminPost(
              `${SUPPORT}/cases/${id}/drafts/${mid}/approve`,
              {},
              storeB
            )
          ).status
        ).toBe(404)
        expect(
          (await adminPost(`${SUPPORT}/cases/${id}/close`, {}, storeB)).status
        ).toBe(404)
        const q = await adminGet(`${SUPPORT}/queue`, storeB)
        expect(q.status).toBe(200)
        expect(JSON.stringify(q.data)).not.toContain(id)
      })

      it("store scope header: missing is 400, unknown is 404, injection-shaped is 400/404, never 500", async () => {
        expect((await adminGet(`${SUPPORT}/queue`, null)).status).toBe(400)
        expect(
          (await adminGet(`${SUPPORT}/queue`, "sc_does_not_exist")).status
        ).toBe(404)
        for (const s of [
          "' or 1=1 --",
          "../sc_x",
          "sc_" + "a".repeat(300),
          "*",
        ]) {
          const r = await adminGet(`${SUPPORT}/queue`, s)
          expect([s, [400, 404].includes(r.status)]).toEqual([s, true])
        }
      })

      it("path ids with traversal or SQL shapes answer 404, never 500", async () => {
        for (const id of [
          "supc_x' or '1'='1",
          "..%2F..%2Fqueue",
          "%00",
          "a".repeat(300),
        ]) {
          const r = await adminGet(`${SUPPORT}/cases/${id}`)
          expect([id, [400, 404].includes(r.status)]).toEqual([id, true])
        }
      })
    })

    // ============================================== public cart/checkout

    describe("public cart and checkout abuse", () => {
      it("checkout start on another store's cart is refused and creates no session", async () => {
        const cart = await container
          .resolve(Modules.CART)
          .createCarts({ currency_code: "eur", sales_channel_id: storeA })
        const r = await api.post(
          `/store/ac/checkout/${cart.id}/start`,
          {},
          { ...ok, headers: storeHeaders(keyB) }
        )
        expect(r.status).toBeGreaterThanOrEqual(400)
        expect(r.status).toBeLessThan(500)
        expect(JSON.stringify(r.data ?? {})).not.toMatch(
          /cs_test_|checkout\.stripe/
        )
      })

      it("a cart cannot be created in another store or moved there", async () => {
        const create = await api.post(
          "/store/carts",
          { currency_code: "eur", sales_channel_id: storeB },
          { ...ok, headers: storeHeaders(keyA) }
        )
        expect(create.status).toBeGreaterThanOrEqual(400)
        expect(create.status).toBeLessThan(500)
        const cart = await container
          .resolve(Modules.CART)
          .createCarts({ currency_code: "eur", sales_channel_id: storeA })
        const move = await api.post(
          `/store/carts/${cart.id}`,
          { sales_channel_id: storeB },
          { ...ok, headers: storeHeaders(keyA) }
        )
        expect(move.status).toBeGreaterThanOrEqual(400)
        expect(move.status).toBeLessThan(500)
      })

      it("cart metadata is refused (no hidden fields into orders)", async () => {
        const r = await api.post(
          "/store/carts",
          { currency_code: "eur", metadata: { is_paid: true } },
          { ...ok, headers: storeHeaders(keyA) }
        )
        expect(r.status).toBe(400)
      })

      // SEC-0915-73 (Low): Medusa's own cart routes do not compare the
      // cart's store with the publishable key's. The cart id is a secret,
      // so another storefront needs it first; store isolation says no.
      it.failing(
        "SEC-0915-73 another store's key cannot read store A's cart",
        async () => {
          const cart = await container
            .resolve(Modules.CART)
            .createCarts({ currency_code: "eur", sales_channel_id: storeA })
          const r = await api.get(`/store/carts/${cart.id}`, {
            ...ok,
            headers: storeHeaders(keyB),
          })
          expect(r.status).toBe(404)
        }
      )
    })

    // ======================================== pricing and launch screens

    describe("pricing approval and launch routes", () => {
      const routes: [string, Record<string, unknown>][] = [
        ["/admin/ac/pricing/proposals/pprp_unknown/apply", {}],
        ["/admin/ac/pricing/proposals/pprp_unknown/reject", {}],
        ["/admin/ac/pricing/history/pphs_unknown/rollback", {}],
        ["/admin/ac/pricing/alerts/ppal_unknown/acknowledge", {}],
        [
          "/admin/ac/launch/packages/lpkg_unknown/accept",
          { approval_id: "appr_unknown" },
        ],
        [
          "/admin/ac/launch/packages/lpkg_unknown/approvals",
          { subject_type: "launch" },
        ],
        [
          "/admin/ac/launch/publish",
          { package_id: "lpkg_unknown", approval_id: "appr_unknown" },
        ],
        ["/admin/ac/launch/unpublish", { link_id: "link_unknown" }],
        ["/admin/ac/launch/rollback", { event_id: "levt_unknown" }],
      ]

      it.each(routes)(
        "POST %s: without store_id 400, unknown store or record 4xx, never 2xx or 500",
        async (path, body) => {
          const none = await adminPost(path, body, null)
          expect([400, 404]).toContain(none.status)
          const unknown = await adminPost(
            path,
            { ...body, store_id: "sc_does_not_exist" },
            null
          )
          expect(unknown.status).toBeGreaterThanOrEqual(400)
          expect(unknown.status).toBeLessThan(500)
          const real = await adminPost(
            path,
            { ...body, store_id: storeB },
            null
          )
          expect(real.status).toBeGreaterThanOrEqual(400)
          expect(real.status).toBeLessThan(500)
        }
      )

      it.each(routes)(
        "POST %s: a deleted admin user gets 403 before anything is looked up",
        async (path, body) => {
          const r = await adminPost(
            path,
            { ...body, store_id: storeA },
            null,
            ghost
          )
          expect(r.status).toBe(403)
        }
      )

      it.each(routes.filter(([p]) => !/\/(accept|approvals)$/.test(p)))(
        "POST %s: a secret API key gets 403 (a person decides)",
        async (path, body) => {
          const r = await adminPost(
            path,
            { ...body, store_id: storeA },
            null,
            apiKey
          )
          expect(r.status).toBe(403)
        }
      )

      it("pricing and launch lists never mix stores: a store filter of B shows none of A", async () => {
        for (const path of [
          "/admin/ac/pricing/proposals",
          "/admin/ac/pricing/history",
          "/admin/ac/pricing/alerts",
          "/admin/ac/launch/packages",
          "/admin/ac/launch/events",
        ]) {
          const r = await adminGet(`${path}?store_id=${storeB}`, null)
          expect([path, r.status < 500]).toEqual([path, true])
          if (r.status === 200)
            expect([path, JSON.stringify(r.data).includes(storeA)]).toEqual([
              path,
              false,
            ])
        }
      })
    })
  },
})
