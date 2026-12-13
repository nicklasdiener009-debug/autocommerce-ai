import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { applyTestEnv } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { DEMO_PRODUCTS } from "../../src/scripts/demo-catalogue"
import { cleanupStagingData } from "../../src/scripts/cleanup-staging"

/**
 * B137-05: staging cleanup removes the demo catalogue, its translations and
 * stale open carts (dry run first), never orders or stores, and the seed
 * rebuilds the demo afterwards.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ getContainer }) => {
    let container: MedusaContainer
    let seeded: SeedResult
    const STAGING = { AC_ENVIRONMENT: "staging" }
    const handles = DEMO_PRODUCTS.map((p) => p.handle)

    const count = async (sql: string, params: unknown[] = []) => {
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      return Number((await pg.raw(sql, params)).rows[0].n)
    }
    const liveDemoProducts = () =>
      count(
        `select count(*) as n from product where deleted_at is null and handle = any(?)`,
        [handles]
      )
    const liveTranslations = () =>
      count(`select count(*) as n from translation where deleted_at is null`)

    beforeAll(async () => {
      container = getContainer()
      seeded = await seedDemo(container, { secondStore: true })
    })

    it("refuses on production and on a production host without AC_ENVIRONMENT", async () => {
      await expect(
        cleanupStagingData(container, {
          apply: true,
          env: { AC_ENVIRONMENT: "production" },
        })
      ).rejects.toMatchObject({ name: "CleanupRefused" })
      await expect(
        cleanupStagingData(container, {
          apply: true,
          env: { NODE_ENV: "production" },
        })
      ).rejects.toMatchObject({ name: "CleanupRefused" })
      expect(await liveDemoProducts()).toBe(handles.length)
    })

    it("dry run lists, deletes nothing; apply removes demo products, their translations and stale open carts only; a re-seed rebuilds; a second cleanup is a no-op", async () => {
      const cartModule = container.resolve(Modules.CART) as any
      const now = new Date()
      const [stale, fresh, done] = await cartModule.createCarts([
        { currency_code: "eur", sales_channel_id: seeded.sales_channel_id },
        { currency_code: "eur", sales_channel_id: seeded.sales_channel_id },
        { currency_code: "eur", sales_channel_id: seeded.sales_channel_id },
      ])
      const pg = container.resolve(
        ContainerRegistrationKeys.PG_CONNECTION
      ) as any
      await pg.raw(
        `update cart set updated_at = now() - interval '3 days' where id = any(?)`,
        [[stale.id, done.id]]
      )
      await pg.raw(
        `update cart set completed_at = now() - interval '3 days' where id = ?`,
        [done.id]
      )
      const translationsBefore = await liveTranslations()
      expect(translationsBefore).toBeGreaterThan(0)

      const dry = await cleanupStagingData(container, { env: STAGING, now })
      expect(dry.applied).toBe(false)
      expect(dry.product_ids).toHaveLength(handles.length)
      expect(dry.translation_ids).toHaveLength(translationsBefore)
      expect(dry.cart_ids).toEqual([stale.id])
      expect(await liveDemoProducts()).toBe(handles.length)

      const run = await cleanupStagingData(container, {
        env: STAGING,
        now,
        apply: true,
      })
      expect(run.applied).toBe(true)
      expect(await liveDemoProducts()).toBe(0)
      expect(await liveTranslations()).toBe(0)
      const left = await cartModule.listCarts(
        { id: [stale.id, fresh.id, done.id] },
        { select: ["id"] }
      )
      expect(left.map((c: any) => c.id).sort()).toEqual(
        [fresh.id, done.id].sort()
      )
      // Stores, channels and keys stay (the seed reuses them).
      expect(
        await count(
          `select count(*) as n from store_profile where deleted_at is null and id = ?`,
          [seeded.store2!.store_id]
        )
      ).toBe(1)

      const again = await seedDemo(container, { secondStore: true })
      expect(again.publishable_key).toBe(seeded.publishable_key)
      expect(again.store2!.store_id).toBe(seeded.store2!.store_id)
      expect(await liveDemoProducts()).toBe(handles.length)
      expect(await liveTranslations()).toBe(translationsBefore)
      expect(
        (await seedDemo(container, { secondStore: true })).created
      ).toEqual({})

      await cleanupStagingData(container, { env: STAGING, apply: true })
      const noop = await cleanupStagingData(container, {
        env: STAGING,
        apply: true,
      })
      expect(noop).toMatchObject({
        product_ids: [],
        translation_ids: [],
      })
    })
  },
})
