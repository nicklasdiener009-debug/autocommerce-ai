import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createProductsWorkflow,
  createStockLocationsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
  updatePriceListsWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv } from "../../../../integration-tests/helpers"
import { StoreLaunchError } from "../errors"
import { apiKeyTitle, priceListTitle } from "../rules"
import type StoreLaunchModuleService from "../service"
import { STORE_LAUNCH_MODULE, StoreSetup } from "../setup"
import { Migration20261211155356 } from "../migrations/Migration20261211155356"

/**
 * store_launch on real Medusa and Postgres (product-lifecycle.md section
 * 7.2, AG-007-02 acceptance 1 and 2): complete and idempotent store setup,
 * every setup-check refusal, store prices only in the store's own list, and
 * the switch refused for API keys. Synthetic data only.
 *
 * The module is not in medusa-config yet (the lead registers it), so the
 * suite adds it to the loaded config before the app boots.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

const USER = { actor_type: "user", actor_id: "user_test_owner" }
const NL = {
  market: "nl",
  locales: ["nl-NL"],
  storefront_url: "https://nl.store.example.test",
}

const expectError = async (
  p: Promise<unknown>,
  code: string,
  status: number
) => {
  const e = await p.then(
    () => null,
    (err) => err
  )
  expect(e).toBeInstanceOf(StoreLaunchError)
  expect({ code: e.code, status: e.status }).toEqual({ code, status })
  return e as StoreLaunchError
}

medusaIntegrationTestRunner({
  testSuite: ({ getContainer, dbConnection }) => {
    let container: MedusaContainer
    let setup: StoreSetup
    let svc: StoreLaunchModuleService
    let locationId = ""

    const graph = (entity: string, fields: string[], filters: object) =>
      container
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({ entity, fields, filters } as any)
        .then((r: any) => r.data as any[])

    const listRules = async (id: string) => {
      const [list] = await container
        .resolve(Modules.PRICING)
        .listPriceLists({ id: [id] }, { relations: ["price_list_rules"] })
      return list as any
    }

    const pricesOf = async (price_list_id: string) =>
      (await container.resolve(Modules.PRICING).listPrices(
        { price_list_id: [price_list_id] } as any,
        {
          relations: ["price_rules"],
          take: null,
        } as any
      )) as any[]

    beforeAll(async () => {
      container = getContainer()
      svc = container.resolve(STORE_LAUNCH_MODULE)
      setup = new StoreSetup(container)
    })

    beforeEach(async () => {
      const { result } = await createStockLocationsWorkflow(container).run({
        input: { locations: [{ name: "Test warehouse" }] },
      })
      locationId = result[0].id
    })

    it("creates a complete store and is idempotent by name", async () => {
      const first = await setup.createStore({ name: "Store A", ...NL })
      expect(first.created).toBe(true)
      const s = first.store
      expect(s).toMatchObject({
        market: "nl",
        currency: "eur",
        locales: ["nl-NL"],
        publication_enabled: false,
        restart_required: true,
      })

      // Key: publishable, linked to this channel only
      const [key] = await graph(
        "api_key",
        ["id", "type", "sales_channels.id"],
        {
          id: s.publishable_key_id,
        }
      )
      expect(key.type).toBe("publishable")
      expect(key.sales_channels.map((c: any) => c.id)).toEqual([
        s.sales_channel_id,
      ])

      // List: override, active, exactly one rule sales_channel_id = [channel]
      const list = await listRules(s.price_list_id)
      expect(list.type).toBe("override")
      expect(list.status).toBe("active")
      expect(
        list.price_list_rules.map((r: any) => [r.attribute, r.value])
      ).toEqual([["sales_channel_id", [s.sales_channel_id]]])

      // Channel linked to the stock location
      const [ch] = await graph("sales_channel", ["id", "stock_locations.id"], {
        id: s.sales_channel_id,
      })
      expect(ch.stock_locations.map((l: any) => l.id)).toEqual([locationId])

      await expect(setup.checkStore(s.id)).resolves.toMatchObject({ id: s.id })

      // Second run: same store, nothing new in Medusa
      const again = await setup.createStore({ name: "Store A", ...NL })
      expect(again).toEqual({ store: s, created: false })
      expect(
        await container
          .resolve(Modules.SALES_CHANNEL)
          .listSalesChannels({ name: "Store A" })
      ).toHaveLength(1)
      expect(
        await container
          .resolve(Modules.API_KEY)
          .listApiKeys({ title: apiKeyTitle("Store A") })
      ).toHaveLength(1)
      expect(
        await container
          .resolve(Modules.PRICING)
          .listPriceLists({ title: priceListTitle("Store A") } as any)
      ).toHaveLength(1)

      // Same name, other settings: refused, not overwritten
      await expectError(
        setup.createStore({ name: "Store A", ...NL, market: "de" }),
        "store_exists",
        409
      )
    })

    it("completes a half-finished setup without duplicating it", async () => {
      // A run that stopped after the channel and the key
      const [channel] = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Store Half" }])
      const [key] = await container.resolve(Modules.API_KEY).createApiKeys([
        {
          title: apiKeyTitle("Store Half"),
          type: "publishable",
          created_by: "",
        },
      ])
      const { store, created } = await setup.createStore({
        name: "Store Half",
        ...NL,
      })
      expect(created).toBe(true)
      expect(store.sales_channel_id).toBe(channel.id)
      expect(store.publishable_key_id).toBe(key.id)
      await expect(setup.checkStore(store.id)).resolves.toBeTruthy()
      expect(
        await container
          .resolve(Modules.SALES_CHANNEL)
          .listSalesChannels({ name: "Store Half" })
      ).toHaveLength(1)
      expect(await svc.listStores()).toHaveLength(1)
    })

    it("concurrent creates of one name make one store", async () => {
      const results = await Promise.all([
        setup.createStore({ name: "Store Race", ...NL }),
        setup.createStore({ name: "Store Race", ...NL }),
      ])
      expect(results.filter((r) => r.created)).toHaveLength(1)
      expect(results[0].store.id).toBe(results[1].store.id)
      expect(await svc.listStores()).toHaveLength(1)
    })

    it("refuses invalid input and an ambiguous stock location", async () => {
      await expectError(
        setup.createStore({ name: "X", ...NL, market: "fr" }),
        "invalid_request",
        400
      )
      await expectError(
        setup.createStore({
          name: "X",
          ...NL,
          storefront_url: "http://evil.example",
        }),
        "invalid_request",
        400
      )
      await createStockLocationsWorkflow(container).run({
        input: { locations: [{ name: "Second warehouse" }] },
      })
      await expectError(
        setup.createStore({ name: "Store Two Loc", ...NL }),
        "stock_location_required",
        409
      )
      const ok = await setup.createStore({
        name: "Store Two Loc",
        ...NL,
        stock_location_id: locationId,
      })
      expect(ok.created).toBe(true)
    })

    describe("checkStore refuses a broken setup (409 store_misconfigured)", () => {
      let storeId = ""
      let s: Awaited<ReturnType<StoreSetup["checkStore"]>>

      beforeEach(async () => {
        const r = await setup.createStore({ name: "Store C", ...NL })
        storeId = r.store.id
        s = r.store
      })

      const refused = async (problem: string) => {
        const e = await expectError(
          setup.checkStore(storeId),
          "store_misconfigured",
          409
        )
        expect(e.message).toContain(problem)
        expect(await setup.inspectStore(storeId)).toContain(problem)
      }

      it("key with a second channel", async () => {
        const [other] = await container
          .resolve(Modules.SALES_CHANNEL)
          .createSalesChannels([{ name: "Other" }])
        await linkSalesChannelsToApiKeyWorkflow(container).run({
          input: { id: s.publishable_key_id, add: [other.id] },
        })
        await refused("publishable_key_other_channel")
      })

      it("key revoked", async () => {
        await container
          .resolve(Modules.API_KEY)
          .revoke({ id: s.publishable_key_id }, { revoked_by: "test" })
        await refused("publishable_key_revoked")
      })

      it("list with another rule", async () => {
        const [other] = await container
          .resolve(Modules.SALES_CHANNEL)
          .createSalesChannels([{ name: "Other 2" }])
        await updatePriceListsWorkflow(container).run({
          input: {
            price_lists_data: [
              {
                id: s.price_list_id,
                rules: { sales_channel_id: [s.sales_channel_id, other.id] },
              },
            ],
          },
        })
        await refused("price_list_rule_invalid")
      })

      it("list without its rule", async () => {
        await updatePriceListsWorkflow(container).run({
          input: { price_lists_data: [{ id: s.price_list_id, rules: {} }] },
        })
        await refused("price_list_rule_invalid")
      })

      it("list of type sale", async () => {
        await container
          .resolve(Modules.PRICING)
          .updatePriceLists([{ id: s.price_list_id, type: "sale" } as any])
        await refused("price_list_not_override")
      })

      it("list not active", async () => {
        await container
          .resolve(Modules.PRICING)
          .updatePriceLists([{ id: s.price_list_id, status: "draft" } as any])
        await refused("price_list_not_active")
      })

      it("list ended", async () => {
        await container.resolve(Modules.PRICING).updatePriceLists([
          {
            id: s.price_list_id,
            ends_at: new Date(Date.now() - 60_000),
          } as any,
        ])
        await refused("price_list_not_active")
      })

      it("stock location link missing", async () => {
        await container.resolve(ContainerRegistrationKeys.LINK).dismiss({
          [Modules.SALES_CHANNEL]: { sales_channel_id: s.sales_channel_id },
          [Modules.STOCK_LOCATION]: { stock_location_id: locationId },
        })
        await refused("stock_location_link_missing")
      })

      it("unknown store is 404", async () => {
        await expectError(
          setup.checkStore("acstore_missing"),
          "store_not_found",
          404
        )
      })

      it("setStorePrices refuses a misconfigured store", async () => {
        await container
          .resolve(Modules.PRICING)
          .updatePriceLists([{ id: s.price_list_id, status: "draft" } as any])
        await expectError(
          setup.setStorePrices(storeId, [
            { variant_id: "variant_x", amount: "2500", currency: "eur" },
          ]),
          "store_misconfigured",
          409
        )
      })
    })

    describe("store prices", () => {
      let variantIds: string[] = []
      let regionId = ""

      beforeEach(async () => {
        const region = await container.resolve(Modules.REGION).createRegions({
          name: "NL test",
          currency_code: "eur",
          countries: ["nl"],
        })
        regionId = region.id
        const { result } = await createProductsWorkflow(container).run({
          input: {
            products: [
              {
                title: "Store price product",
                status: "draft",
                options: [{ title: "Size", values: ["S", "M"] }],
                variants: ["S", "M"].map((v) => ({
                  title: v,
                  options: { Size: v },
                  manage_inventory: false,
                  prices: [{ currency_code: "eur", amount: 20 }],
                })),
              },
            ],
          },
        })
        variantIds = result[0].variants.map((v: any) => v.id)
      })

      it("lands only in the store's list, upserts, and keeps the base price", async () => {
        const a = (await setup.createStore({ name: "Store PA", ...NL })).store
        const b = (await setup.createStore({ name: "Store PB", ...NL })).store
        await svc.markRestarted(a.id)

        const r1 = await setup.setStorePrices(a.id, [
          { variant_id: variantIds[0], amount: "2500", currency: "eur" },
          {
            variant_id: variantIds[0],
            amount: 2600,
            currency: "eur",
            region_id: regionId,
          },
          { variant_id: variantIds[1], amount: "2550", currency: "eur" },
        ])
        expect(r1).toMatchObject({ created: 3, updated: 0 })
        // First price: both processes must restart again (section 7.2)
        expect(r1.store.restart_required).toBe(true)

        const rowsA = await pricesOf(a.price_list_id)
        expect(rowsA).toHaveLength(3)
        const amounts = rowsA
          .map((p) => [
            Number(p.amount),
            p.currency_code,
            p.min_quantity ?? null,
            p.max_quantity ?? null,
            (p.price_rules ?? []).map((r: any) => [r.attribute, r.value]),
          ])
          .sort((x, y) => (x[0] as number) - (y[0] as number))
        expect(amounts).toEqual([
          [25, "eur", null, null, []],
          [25.5, "eur", null, null, []],
          [26, "eur", null, null, [["region_id", regionId]]],
        ])
        expect(await pricesOf(b.price_list_id)).toHaveLength(0)

        // Upsert: same variant and region updates, no new row
        await svc.markRestarted(a.id)
        const r2 = await setup.setStorePrices(a.id, [
          { variant_id: variantIds[0], amount: "2700", currency: "eur" },
        ])
        expect(r2).toMatchObject({ created: 0, updated: 1 })
        expect(r2.store.restart_required).toBe(false)
        const after = await pricesOf(a.price_list_id)
        expect(after).toHaveLength(3)
        expect(after.map((p) => Number(p.amount)).sort()).toEqual([
          25.5, 26, 27,
        ])

        // Base prices (no list) untouched
        const [variant] = await graph(
          "variant",
          ["id", "price_set.prices.amount", "price_set.prices.price_list_id"],
          { id: variantIds[0] }
        )
        const base = variant.price_set.prices.filter(
          (p: any) => !p.price_list_id
        )
        expect(base.map((p: any) => Number(p.amount))).toEqual([20])
      })

      it("refuses bad rows, unknown variants and regions", async () => {
        const a = (await setup.createStore({ name: "Store PC", ...NL })).store
        for (const bad of [
          [{ variant_id: variantIds[0], amount: "25.00", currency: "eur" }],
          [{ variant_id: variantIds[0], amount: "0", currency: "eur" }],
          [{ variant_id: variantIds[0], amount: "2500", currency: "usd" }],
          [
            {
              variant_id: variantIds[0],
              amount: "2500",
              currency: "eur",
              min_quantity: 2,
            },
          ],
          [
            { variant_id: variantIds[0], amount: "2500", currency: "eur" },
            { variant_id: variantIds[0], amount: "2600", currency: "eur" },
          ],
        ])
          await expectError(
            setup.setStorePrices(a.id, bad),
            "invalid_request",
            400
          )
        await expectError(
          setup.setStorePrices(a.id, [
            { variant_id: "variant_missing", amount: "2500", currency: "eur" },
          ]),
          "variant_not_found",
          404
        )
        await expectError(
          setup.setStorePrices(a.id, [
            {
              variant_id: variantIds[0],
              amount: "2500",
              currency: "eur",
              region_id: "reg_missing",
            },
          ]),
          "region_not_found",
          404
        )
        expect(await pricesOf(a.price_list_id)).toHaveLength(0)
      })
    })

    describe("store switch and restart flag", () => {
      it("only a signed-in admin user changes the switch", async () => {
        const { store } = await setup.createStore({ name: "Store S", ...NL })
        for (const auth of [
          { actor_type: "api-key", actor_id: "apk_test" },
          { actor_type: "customer", actor_id: "cus_test" },
          { actor_type: "user" },
          null,
          undefined,
        ])
          await expectError(
            setup.setPublicationEnabled(store.id, true, auth as any),
            "publication_switch_forbidden",
            403
          )
        expect((await svc.getStore(store.id)).publication_enabled).toBe(false)

        expect((store as any).publication_enabled_by ?? null).toBeNull()
        const before = Date.now() - 5000
        const on = await setup.setPublicationEnabled(store.id, true, USER)
        expect(on.publication_enabled).toBe(true)
        // S-05: who turned it on, and when.
        expect((on as any).publication_enabled_by).toBe(USER.actor_id)
        expect(
          Date.parse((on as any).publication_enabled_at)
        ).toBeGreaterThanOrEqual(before)
        const off = await setup.setPublicationEnabled(store.id, false, USER)
        expect(off.publication_enabled).toBe(false)
        expect((off as any).publication_enabled_by).toBe(USER.actor_id)

        const restarted = await setup.markRestarted(store.id)
        expect(restarted.restart_required).toBe(false)
      })

      it("only a signed-in admin user changes the measurement switch", async () => {
        const { store } = await setup.createStore({ name: "Store M", ...NL })
        expect(store.measurement_cart_counts_enabled).toBe(false)
        for (const auth of [
          { actor_type: "api-key", actor_id: "apk_test" },
          { actor_type: "user" },
          null,
        ])
          await expectError(
            setup.setMeasurementCartCountsEnabled(store.id, true, auth as any),
            "measurement_switch_forbidden",
            403
          )
        const on = await setup.setMeasurementCartCountsEnabled(
          store.id,
          true,
          USER
        )
        expect(on.measurement_cart_counts_enabled).toBe(true)
        expect(on.publication_enabled).toBe(false)
        const off = await setup.setMeasurementCartCountsEnabled(
          store.id,
          false,
          USER
        )
        expect(off.measurement_cart_counts_enabled).toBe(false)
      })
    })

    describe("module service", () => {
      it("generated writers are disabled", async () => {
        const { store } = await setup.createStore({ name: "Store W", ...NL })
        for (const call of [
          () =>
            (svc as any).updateStoreProfileRecords({
              id: store.id,
              publication_enabled: true,
            }),
          () => (svc as any).createStoreProfileRecords({}),
          () => (svc as any).deleteStoreProfileRecords(store.id),
          () => (svc as any).createLaunchPackageRecords({}),
          () => (svc as any).createPublicationEventRecords({}),
          () => (svc as any).updatePublicationEventRecords({}),
        ])
          await expectError(call(), "write_forbidden", 403)
        expect((await svc.getStore(store.id)).publication_enabled).toBe(false)
      })

      it("refuses a profile that reuses another store's key or list", async () => {
        const { store } = await setup.createStore({ name: "Store K", ...NL })
        await expectError(
          svc.insertStoreProfile({
            sales_channel_id: "sc_other",
            publishable_key_id: store.publishable_key_id,
            price_list_id: "plist_other",
            market: "nl",
            locales: ["nl-NL"],
            storefront_url: "https://x.example.test",
          }),
          "store_misconfigured",
          409
        )
      })
    })

    it("down migration drops only this module's tables", async () => {
      const tables = async () =>
        (
          await dbConnection.raw(
            `select table_name from information_schema.tables where table_schema = 'public' order by 1`
          )
        ).rows.map((r: any) => r.table_name) as string[]
      const run = async (dir: "up" | "down") => {
        const sql: string[] = []
        const m = Object.create(Migration20261211155356.prototype)
        m.addSql = (q: string) => sql.push(q)
        await m[dir]()
        for (const q of sql) await dbConnection.raw(q)
      }
      const own = ["launch_package", "publication_event", "store_profile"]
      const before = await tables()
      expect(before).toEqual(expect.arrayContaining(own))
      await run("down")
      const after = await tables()
      expect(before.filter((t) => !after.includes(t)).sort()).toEqual(own)
      expect(after).toEqual(
        expect.arrayContaining([
          "approval",
          "lifecycle_event",
          "price_list",
          "sales_channel",
        ])
      )
      await run("up")
      expect(await tables()).toEqual(before)
    })
  },
})
