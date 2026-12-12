import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import {
  migrateHandlesDown,
  migrateHandlesUp,
  setRedirectServing,
} from "../../src/modules/catalogue-import/lib/handle-migration"
import { containerHandlePorts } from "../../src/modules/catalogue-import/lib/handle-ports"

/**
 * B127-07 (IR-W2-118 M1): a product imported with the old default handle
 * `imp-<source>-<supplier id>` is migrated to a neutral handle on Postgres;
 * the old handle answers through the redirect route, a second run changes
 * nothing, and down restores the old handle.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

const OLD = "imp-acme-feed-sup-77"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let productId = ""
    const ok = { validateStatus: () => true }
    const get = (p: string) =>
      api.get(p, {
        ...ok,
        headers: { "x-publishable-api-key": seed.publishable_key },
      })
    const handleOf = async () => {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["handle"],
        filters: { id: productId },
      })
      return (data[0] as any).handle as string
    }

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["id"],
        filters: { handle: seed.product_handles[0] },
      })
      productId = (data[0] as any).id
      const products = container.resolve(Modules.PRODUCT) as any
      await products.updateProducts(productId, {
        external_id: "acme-feed:SUP-77",
        handle: OLD,
      })
    })

    it("up, redirect, idempotent rerun, down", async () => {
      const ports = containerHandlePorts(container)
      expect((await migrateHandlesUp(ports, { dry: true })).migrated).toBe(1)
      expect(await handleOf()).toBe(OLD)

      expect(await migrateHandlesUp(ports)).toMatchObject({
        migrated: 1,
        failed: 0,
      })
      const fresh = await handleOf()
      expect(fresh).not.toBe(OLD)
      expect(fresh).toMatch(/^[a-z0-9-]+-[0-9a-f]{8}$/)
      expect(fresh).not.toMatch(/acme|sup-77/)

      // IR-W2-122 M1: written dark; nothing is served before the store opts in.
      expect(
        (await get(`/store/ac/product-redirect?handle=${OLD}`)).status
      ).toBe(404)
      expect(
        await setRedirectServing(ports, {
          channels: ["sc_other_store"],
          serve: true,
        })
      ).toMatchObject({ migrated: 0, skipped: 1 })
      expect(
        (await get(`/store/ac/product-redirect?handle=${OLD}`)).status
      ).toBe(404)
      expect(
        await setRedirectServing(ports, {
          channels: [seed.sales_channel_id],
          serve: true,
        })
      ).toMatchObject({ migrated: 1, failed: 0 })
      const r = await get(`/store/ac/product-redirect?handle=${OLD}`)
      expect(r.status).toBe(200)
      expect(r.data).toEqual({ handle: fresh })
      const listed = await get(`/store/products?handle=${fresh}`)
      expect(listed.data.products).toHaveLength(1)
      const gone = await get(`/store/products?handle=${OLD}`)
      expect(gone.data.products).toHaveLength(0)

      expect(
        await get(`/store/ac/product-redirect?handle=${fresh}`)
      ).toMatchObject({ status: 404 })
      expect(
        await get(`/store/ac/product-redirect?handle=IMP-X`)
      ).toMatchObject({ status: 404 })
      const noKey = await api.get(
        `/store/ac/product-redirect?handle=${OLD}`,
        ok
      )
      expect(noKey.status).not.toBe(200)

      expect((await migrateHandlesUp(ports)).migrated).toBe(0)
      expect(await handleOf()).toBe(fresh)

      await setRedirectServing(ports, {
        channels: [seed.sales_channel_id],
        serve: false,
      })
      expect(
        (await get(`/store/ac/product-redirect?handle=${OLD}`)).status
      ).toBe(404)

      expect(await migrateHandlesDown(ports)).toMatchObject({
        migrated: 1,
        failed: 0,
      })
      expect(await handleOf()).toBe(OLD)
      expect(
        (await get(`/store/ac/product-redirect?handle=${OLD}`)).status
      ).toBe(404)
      expect((await migrateHandlesDown(ports)).migrated).toBe(0)
    })
  },
})
