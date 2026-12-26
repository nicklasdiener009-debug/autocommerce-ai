import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../helpers"
import {
  seedDemo,
  STORE2_HANDLES,
  type SeedResult,
} from "../../src/scripts/seed-demo"
import { ORDER_ACCESS_MODULE } from "../../src/modules/order-access"
import type OrderAccessModuleService from "../../src/modules/order-access/service"
import { signOrderLink } from "../../src/lib/order-link"

/**
 * Multi-store isolation of the public store API (B184-01). Two stores share
 * one backend, one seller identity and one mail sender (DEC), but their data
 * is per store: a publishable key of store B never reads or changes a record
 * of store A, even with A's bearer secrets (order token, signed order link,
 * cart id). Admin-side isolation is in store-isolation.spec.ts; product
 * prices per store in seed-two-stores.spec.ts and store-two-store-regression.
 *
 * Covered here: order status (token and signed link), invoices, self-service
 * (order lines, cancel, return, privacy), support contact, carts (read,
 * write, line items, checkout start), product read, search and the store
 * read cache. Everything is SIMULATED data; no external call is made.
 */

applyTestEnv()
process.env.SELF_SERVICE_IP_RATE_LIMIT = "1000"
process.env.SELF_SERVICE_EMAIL_RATE_LIMIT = "1000"
process.env.SUPPORT_ACK_TRANSPORT = "test"
process.env.TRUSTED_PROXY_HOPS = "1"
jest.setTimeout(240 * 1000)
// Test-only link secret (>= 32 chars), built by concatenation.
process.env.ORDER_LINK_SECRET = [
  "isolation",
  "test",
  "only",
  "link",
  "secret",
  "0123",
].join("-")

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let keyA = ""
    let keyB = ""
    let keyAB = ""
    let chA = ""
    let chB = ""
    let seq = 0
    let ipSeq = 0
    const ok = { validateStatus: () => true }
    const nextIp = () => `198.51.100.${(++ipSeq % 250) + 1}`
    const h = (key: string, extra: Record<string, string> = {}) => ({
      "x-publishable-api-key": key,
      "x-forwarded-for": nextIp(),
      ...extra,
    })
    const get = (p: string, key: string, extra: Record<string, string> = {}) =>
      api.get(p, { ...ok, headers: h(key, extra) })
    const post = (p: string, body: unknown, key: string) =>
      api.post(p, body, { ...ok, headers: h(key) })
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

    async function createKey(title: string, channels: string[]) {
      const { result } = await createApiKeysWorkflow(container).run({
        input: { api_keys: [{ title, type: "publishable", created_by: "" }] },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: result[0].id, add: channels },
      })
      return result[0].token
    }

    /** An order of `channel` with its cart link and a fresh access token. */
    async function seedOrder(channel: string) {
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: channel })
      const email = `isolation${++seq}@example.test`
      const created = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: channel,
        email,
        items: [{ title: "Synthetic item", quantity: 1, unit_price: 1000 }],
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
          fields: ["id", "display_id", "items.id"],
          filters: { id: created.id },
        })
      return {
        id: created.id,
        display_id: Number(data[0].display_id),
        ref: access.order_ref,
        token: access.access_token,
        email,
        line: (data[0] as any).items[0].id as string,
      }
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container, { secondStore: true })
      keyA = seed.publishable_key
      keyB = seed.store2!.publishable_key
      chA = seed.sales_channel_id
      chB = seed.store2!.sales_channel_id
      keyAB = await createKey("isolation AB", [chA, chB])
    })

    beforeEach(() => {
      container = getContainer()
      process.env.RATE_LIMIT_PREFIX = `${TEST_ENV.RATE_LIMIT_PREFIX}:iso:${++seq}`
    })

    describe("order status and invoices", () => {
      it("store B's key never reads store A's order, with A's token or signed link", async () => {
        const o = await seedOrder(chA)
        const link = signOrderLink(o.ref, Date.now() / 1000)!
        expect(link).toMatch(/^l1\./)
        const status = `/store/ac/orders/${o.ref}/status`
        const invoices = `/store/ac/orders/${o.ref}/invoices`
        const rows: [string, number][] = []
        for (const [label, token] of [
          ["token", o.token],
          ["link", link],
        ] as const) {
          for (const [k, key] of [
            ["A", keyA],
            ["B", keyB],
          ] as const) {
            const t = { "x-ac-order-token": token }
            rows.push([
              `status ${label} ${k}`,
              (await get(status, key, t)).status,
            ])
            rows.push([
              `invoices ${label} ${k}`,
              (await get(invoices, key, t)).status,
            ])
          }
        }
        expect(rows).toEqual([
          ["status token A", 200],
          ["invoices token A", 200],
          ["status token B", 404],
          ["invoices token B", 404],
          ["status link A", 200],
          ["invoices link A", 200],
          ["status link B", 404],
          ["invoices link B", 404],
        ])
        // Same answer as an unknown order: no hint that the ref exists.
        const b = await get(status, keyB, { "x-ac-order-token": o.token })
        expect(b.data).toEqual({
          code: "not_found",
          message: "Order not found",
        })
      })

      it("a key for both channels still reads the order (Medusa key semantics)", async () => {
        const o = await seedOrder(chB)
        const r = await get(`/store/ac/orders/${o.ref}/status`, keyAB, {
          "x-ac-order-token": o.token,
        })
        expect(r.status).toBe(200)
      })
    })

    describe("self-service and support", () => {
      it("store B's key gets 404 for A's order lines, cancel and return, and writes nothing", async () => {
        const o = await seedOrder(chA)
        const proof = {
          display_id: o.display_id,
          email: o.email,
          order_ref: o.ref,
          token: o.token,
        }
        const before = {
          cases: await count("support_case", "true", []),
          returns: await count("return_request", "true", []),
        }
        const lines = await post(
          "/store/ac/self-service/order-lines",
          { order: proof },
          keyB
        )
        const cancel = await post(
          "/store/ac/self-service/cancel-request",
          { order: proof, reason: "changed_mind" },
          keyB
        )
        const ret = await post(
          "/store/ac/self-service/return-request",
          {
            order: proof,
            lines: [{ order_line_id: o.line, quantity: 1 }],
            reason_code: "changed_mind",
          },
          keyB
        )
        expect([lines.status, cancel.status, ret.status]).toEqual([
          404, 404, 404,
        ])
        expect(await count("support_case", "true", [])).toBe(before.cases)
        expect(await count("return_request", "true", [])).toBe(before.returns)
        // Control: A's key sees the line.
        const own = await post(
          "/store/ac/self-service/order-lines",
          { order: proof },
          keyA
        )
        expect(own.status).toBe(200)
      })

      it("support contact and privacy request from store B never link A's order or land in A", async () => {
        const o = await seedOrder(chA)
        const casesA = await count("support_case", "store_id = ?", [chA])
        const contact = await post(
          "/store/ac/support/contact",
          {
            email: o.email,
            language: "en",
            message: "Where is my order? isolation test",
            order_ref: o.ref,
            token: o.token,
          },
          keyB
        )
        const privacy = await post(
          "/store/ac/self-service/privacy-request",
          {
            email: o.email,
            kind: "access",
            language: "en",
            order_ref: o.ref,
            token: o.token,
          },
          keyB
        )
        // Both answer the generic receipt (no oracle about the order).
        expect([contact.status, privacy.status]).toEqual([202, 202])
        expect(await count("support_case", "store_id = ?", [chA])).toBe(casesA)
        // Nothing stored in B claims a verified link to A's order.
        const linked = await pg().raw(
          `select count(*)::int as n from support_case where store_id = ? and order_id = ?`,
          [chB, o.id]
        )
        expect(Number(linked.rows[0].n)).toBe(0)
      })
    })

    describe("carts", () => {
      it("store B's key cannot read, change or check out store A's cart", async () => {
        const created = await post(
          "/store/carts",
          { region_id: seed.region_ids.nl },
          keyA
        )
        expect(created.status).toBe(200)
        const cart = created.data.cart
        expect(cart.sales_channel_id).toBe(chA)
        const rows: [string, number][] = [
          ["get A", (await get(`/store/carts/${cart.id}`, keyA)).status],
          ["get B", (await get(`/store/carts/${cart.id}`, keyB)).status],
          [
            "update B",
            (
              await post(
                `/store/carts/${cart.id}`,
                { email: "intruder@example.test" },
                keyB
              )
            ).status,
          ],
          [
            "shipping options B",
            (await get(`/store/shipping-options?cart_id=${cart.id}`, keyB))
              .status,
          ],
          [
            "checkout B",
            (await post(`/store/ac/checkout/${cart.id}/start`, {}, keyB))
              .status,
          ],
        ]
        expect(rows.map(([l, s]) => [l, s === 200])).toEqual([
          ["get A", true],
          ["get B", false],
          ["update B", false],
          ["shipping options B", false],
          ["checkout B", false],
        ])
        // The cart is unchanged.
        const after = await get(`/store/carts/${cart.id}`, keyA)
        expect(after.data.cart.email ?? null).not.toBe("intruder@example.test")
      })

      it("store B's key cannot add a line to store A's cart", async () => {
        const created = await post(
          "/store/carts",
          { region_id: seed.region_ids.nl },
          keyA
        )
        const cartId = created.data.cart.id
        const { data } = await container
          .resolve(ContainerRegistrationKeys.QUERY)
          .graph({
            entity: "product",
            fields: ["handle", "variants.id"],
            filters: { handle: STORE2_HANDLES[0] },
          })
        const variant = (data[0] as any).variants[0].id
        const r = await post(
          `/store/carts/${cartId}/line-items`,
          { variant_id: variant, quantity: 1 },
          keyB
        )
        expect(r.status).not.toBe(200)
        const own = await get(`/store/carts/${cartId}`, keyA)
        expect(own.data.cart.items ?? []).toHaveLength(0)
      })
    })

    describe("catalogue, search and read cache", () => {
      it("a product only in store A is absent from store B's read, list and search, cache warm", async () => {
        const onlyA = seed.product_handles.find(
          (x) => !(STORE2_HANDLES as readonly string[]).includes(x)
        )!
        expect(onlyA).toBeTruthy()
        const { data } = await container
          .resolve(ContainerRegistrationKeys.QUERY)
          .graph({
            entity: "product",
            fields: ["id", "title"],
            filters: { handle: onlyA },
          })
        const p = data[0] as { id: string; title: string }
        const word = encodeURIComponent(p.title.split(" ").slice(-1)[0])
        const paths = [
          `/store/products?handle=${onlyA}`,
          `/store/products?q=${word}&limit=50`,
          `/store/products?limit=100`,
        ]
        // Warm the cache with A's key first: B must not get A's entry.
        for (const path of paths) {
          const a = await api.get(path, {
            ...ok,
            headers: { "x-publishable-api-key": keyA },
          })
          expect([path, a.status]).toEqual([path, 200])
          expect(a.data.products.map((x: any) => x.id)).toContain(p.id)
        }
        for (const path of paths) {
          const b = await api.get(path, {
            ...ok,
            headers: { "x-publishable-api-key": keyB },
          })
          expect([path, b.status]).toEqual([path, 200])
          expect([
            path,
            b.data.products.map((x: any) => x.id).includes(p.id),
          ]).toEqual([path, false])
        }
        const one = await api.get(`/store/products/${p.id}`, {
          ...ok,
          headers: { "x-publishable-api-key": keyB },
        })
        expect(one.status).toBe(404)
      })
    })
  },
})
