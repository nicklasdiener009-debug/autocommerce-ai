import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, NL_ADDRESS, TEST_EMAIL } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"

/**
 * AG-007-21: parallel first use of one guest e-mail on several carts must
 * not answer Medusa's 400 "customer already exists"; one customer results.
 */
applyTestEnv()
jest.setTimeout(120 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    const headers = () => ({ "x-publishable-api-key": seed.publishable_key })
    const post = (path: string, body: unknown = {}) =>
      api.post(path, body, { validateStatus: () => true, headers: headers() })

    beforeEach(async () => {
      container = getContainer()
      seed = await seedDemo(container)
    })

    const carts = (n: number) =>
      Promise.all(
        Array.from({ length: n }, async () => {
          const r = await post("/store/carts", {
            region_id: seed.region_ids.nl,
          })
          return r.data.cart.id as string
        })
      )
    const update = (id: string, email: string) =>
      post(`/store/carts/${id}`, {
        email,
        shipping_address: NL_ADDRESS,
        billing_address: NL_ADDRESS,
      })

    it("six parallel first updates with one e-mail all succeed, one customer", async () => {
      const ids = await carts(6)
      const res = await Promise.all(ids.map((id) => update(id, TEST_EMAIL)))
      expect(res.map((r) => r.status)).toEqual(Array(6).fill(200))
      const customers = await container
        .resolve(Modules.CUSTOMER)
        .listCustomers({ email: TEST_EMAIL })
      expect(customers).toHaveLength(1)
    })

    it("case and spacing twins of one e-mail share the lock", async () => {
      const ids = await carts(4)
      const variants = [
        TEST_EMAIL,
        TEST_EMAIL.toUpperCase(),
        ` ${TEST_EMAIL}`,
        TEST_EMAIL,
      ]
      const res = await Promise.all(ids.map((id, i) => update(id, variants[i])))
      for (const r of res) expect([200, 400]).toContain(r.status)
      expect(res.filter((r) => r.status === 200).length).toBeGreaterThan(0)
      expect(
        res.filter(
          (r) => r.status === 400 && /already exists/i.test(r.data?.message)
        )
      ).toHaveLength(0)
    })

    it("parallel cart creates with one e-mail all succeed, one customer", async () => {
      const email = "create-race@example.com"
      const res = await Promise.all(
        Array.from({ length: 6 }, () =>
          post("/store/carts", { region_id: seed.region_ids.nl, email })
        )
      )
      expect(res.map((r) => r.status)).toEqual(Array(6).fill(200))
      const customers = await container
        .resolve(Modules.CUSTOMER)
        .listCustomers({ email })
      expect(customers).toHaveLength(1)
    })

    it("updates without an e-mail are not locked", async () => {
      const [id] = await carts(1)
      const r = await post(`/store/carts/${id}`, {
        shipping_address: NL_ADDRESS,
      })
      expect(r.status).toBe(200)
    })
  },
})
