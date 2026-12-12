import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import {
  parseProvisionSpec,
  type ProvisionSpec,
} from "../../../lib/store-registry"
import LocalisationStatus from "../models/localisation-status"
import { EVENT_APPEND_ONLY_DOWN, EVENT_APPEND_ONLY_UP } from "../event-guard"
import StoreRegistryEntry from "../models/store-registry-entry"
import StoreRegistryEvent from "../models/store-registry-event"
import StoreRegistryModuleService from "../service"

jest.setTimeout(120000)

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}
const admin = { type: "admin" as const, id: "user_1" }
const system = { type: "system" as const, id: "job_test" }
const allow = { decision: "allow" as const, policy_version: "test-v1" }
const H = (c: string) => c.repeat(64)

const spec = (over: Record<string, unknown> = {}): ProvisionSpec =>
  parseProvisionSpec({
    name: "Store",
    brand: "Brand",
    niche: "niche",
    markets: ["nl", "de"],
    languages: ["nl-NL", "de-DE"],
    currencies: ["eur"],
    storefront_url: "http://localhost:8000",
    policy_refs: { terms: "t", privacy: "p", returns: "r", imprint: "i" },
    ...over,
  }).spec

moduleIntegrationTestRunner<StoreRegistryModuleService>({
  moduleName: "store_registry",
  resolve: "./src/modules/store-registry",
  moduleModels: [StoreRegistryEntry, StoreRegistryEvent, LocalisationStatus],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const create = (
      store_id = "acstore_a",
      sales_channel_id = "sc_a",
      over: Record<string, unknown> = {}
    ) =>
      service.createEntry({
        store_id,
        sales_channel_id,
        spec: spec(over),
        actor: admin,
      })

    it("generated writers are disabled", async () => {
      for (const n of [
        "createStoreRegistryEntries",
        "updateStoreRegistryEntries",
        "deleteStoreRegistryEntries",
        "createStoreRegistryEvents",
        "updateLocalisationStatuses",
      ])
        expect((await failure((service as any)[n]({}))).code).toBe(
          "write_forbidden"
        )
    })

    it("creates idempotently and refuses other settings or another channel", async () => {
      const first = await create()
      expect(first).toMatchObject({
        created: true,
        entry: { status: "draft", sales_channel_id: "sc_a", version: 1 },
      })
      expect((await create()).created).toBe(false)
      expect(
        (await failure(create("acstore_a", "sc_a", { brand: "Other" }))).code
      ).toBe("store_exists")
      expect((await failure(create("acstore_a", "sc_other"))).code).toBe(
        "store_exists"
      )
      expect((await failure(create("acstore_x", "sc_a"))).code).toBe(
        "store_exists"
      )
      expect((await service.findEntryByChannel("sc_a"))?.store_id).toBe(
        "acstore_a"
      )
      expect(await service.findEntryByChannel("sc_none")).toBeNull()
      expect(await service.findEntry("bad id")).toBeNull()
      expect((await failure(service.getEntry("acstore_none"))).code).toBe(
        "store_not_found"
      )
    })

    it("serialises concurrent creates of one store", async () => {
      const results = await Promise.allSettled([create(), create(), create()])
      const ok = results.filter(
        (r) => r.status === "fulfilled"
      ) as PromiseFulfilledResult<{ created: boolean }>[]
      expect(ok.filter((r) => r.value.created)).toHaveLength(1)
      expect((await service.listEntries()).count).toBe(1)
    })

    it("changes status only through the table, for admins, with version checks", async () => {
      await create()
      expect(
        (await failure(service.changeStatus("acstore_a", "staging", system)))
          .code
      ).toBe("forbidden")
      expect(
        (await failure(service.changeStatus("acstore_a", "active", admin))).code
      ).toBe("activation_requires_governance")
      expect(
        (await failure(service.changeStatus("acstore_a", "staging", admin, 9)))
          .code
      ).toBe("version_conflict")
      const e = await service.changeStatus("acstore_a", "staging", admin, 1)
      expect([e.status, e.version]).toEqual(["staging", 2])
      expect(
        (await failure(service.changeStatus("acstore_none", "staging", admin)))
          .code
      ).toBe("store_not_found")
      expect(
        (await service.listEntries({ status: "staging" })).entries
      ).toHaveLength(1)
      expect(
        (await failure(service.listEntries({ status: "live" as any }))).code
      ).toBe("invalid_request")
    })

    it("activates only with an allow, once per key, and only one of two racing keys wins", async () => {
      await create()
      await service.changeStatus("acstore_a", "staging", admin)
      const act = (
        key: string,
        authorization: any = allow,
        actor: any = admin
      ) =>
        service.activate("acstore_a", {
          actor,
          authorization,
          idempotency_key: key,
        })
      expect(
        (await failure(act("k0", { decision: "deny", policy_version: "x" })))
          .code
      ).toBe("governance_denied")
      expect((await failure(act("k0", allow, system))).code).toBe("forbidden")
      expect((await failure(act("bad key!"))).code).toBe("invalid_request")
      const results = await Promise.allSettled([act("k1"), act("k2")])
      const won = results.filter((r) => r.status === "fulfilled")
      const lost = results.filter(
        (r) => r.status === "rejected"
      ) as PromiseRejectedResult[]
      expect([won.length, lost.map((r) => r.reason.code)]).toEqual([
        1,
        ["invalid_transition"],
      ])
      const winner = (won[0] as any).value
      expect(winner).toMatchObject({
        changed: true,
        entry: { status: "active" },
      })
      const winKey = results[0].status === "fulfilled" ? "k1" : "k2"
      expect(await service.activationAttempt("acstore_a", winKey)).toBe(
        "succeeded"
      )
      expect((await act(winKey)).changed).toBe(false)
      expect(await service.activationAttempt("acstore_b", winKey)).toBe(
        "other_store"
      )

      await service.recordActivationFailure("acstore_a", "k-failed", admin)
      expect(await service.activationAttempt("acstore_a", "k-failed")).toBe(
        "failed"
      )
      expect(await service.activationAttempt("acstore_a", "k-new")).toBeNull()
      await service.changeStatus("acstore_a", "paused", admin)
      // a burned key or a used key after a later pause cannot activate
      expect((await failure(act("k-failed"))).code).toBe(
        "idempotency_key_reused"
      )
      expect((await failure(act(winKey))).code).toBe("idempotency_key_reused")
      expect((await act("k3")).entry.status).toBe("active")
      const events = await service.listEvents("acstore_a")
      expect(events[0]).toMatchObject({
        to_status: "active",
        from_status: "paused",
        policy_version: "test-v1",
      })
    })

    it("validates and stores storefront config and supplier rules per store", async () => {
      await create()
      await create("acstore_b", "sc_b", {
        markets: ["de"],
        languages: ["de-DE"],
      })
      expect(
        (
          await failure(
            service.setStorefrontConfig("acstore_a", { theme: {} }, admin)
          )
        ).code
      ).toBe("invalid_request")
      expect(
        (await failure(service.setStorefrontConfig("acstore_a", {}, system)))
          .code
      ).toBe("forbidden")
      const cfg = {
        theme: {
          primary_color: "#000000",
          accent_color: "#111111",
          background_color: "#ffffff",
          text_color: "#222222",
          font_family: "sans",
          radius_px: 0,
        },
        legal_pages: {
          terms: "/a",
          privacy: "/b",
          returns: "/c",
          imprint: "/d",
        },
      }
      expect(
        (await service.setStorefrontConfig("acstore_a", cfg, admin))
          .storefront_config
      ).toEqual(cfg)
      expect(
        (await service.getEntry("acstore_b")).storefront_config
      ).not.toEqual(cfg)
      expect(
        (
          await failure(
            service.setSupplierRules(
              "acstore_b",
              { nl: { blocked_supplier_ids: [] } },
              admin
            )
          )
        ).code
      ).toBe("invalid_request")
      const e = await service.setSupplierRules(
        "acstore_a",
        { de: { blocked_supplier_ids: ["s2", "s1"] } },
        admin
      )
      expect(e.supplier_rules).toEqual({
        de: { blocked_supplier_ids: ["s1", "s2"] },
      })
      expect((await service.getEntry("acstore_b")).supplier_rules).toEqual({})
      expect(
        (await service.listEvents("acstore_b")).map((x: any) => x.kind)
      ).toEqual(["created"])
    })

    it("keeps localisation per store, resets reviews on a new draft, and survives concurrent first writes", async () => {
      await create()
      await create("acstore_b", "sc_b")
      const set = (
        store: string,
        locale: string,
        status: any,
        content_hash?: string,
        actor: any = admin
      ) =>
        service.setLocalisation(
          store,
          { product_id: "prod_1", locale, status, content_hash },
          actor
        )
      const first = await Promise.allSettled([
        set("acstore_a", "nl-NL", "machine_draft", H("1"), system),
        set("acstore_a", "nl-NL", "machine_draft", H("1"), system),
      ])
      expect(first.every((r) => r.status === "fulfilled")).toBe(true)
      expect((await service.listLocalisation("acstore_a")).count).toBe(1)
      expect(
        (await failure(set("acstore_a", "nl-NL", "reviewed", H("1"), system)))
          .code
      ).toBe("forbidden")
      expect((await set("acstore_a", "nl-NL", "reviewed", H("1"))).status).toBe(
        "reviewed"
      )
      expect(
        (await service.localisationGate("acstore_a", "prod_1")).publishable
      ).toBe(false)
      await set("acstore_a", "de-DE", "machine_draft", H("2"), system)
      await set("acstore_a", "de-DE", "reviewed", H("2"))
      expect(
        (await service.localisationGate("acstore_a", "prod_1")).publishable
      ).toBe(true)
      await set("acstore_a", "de-DE", "machine_draft", H("3"), system)
      expect(
        (await service.localisationGate("acstore_a", "prod_1")).publishable
      ).toBe(false)
      // store B sees none of A's rows
      expect((await service.listLocalisation("acstore_b")).count).toBe(0)
      expect(
        (await service.localisationGate("acstore_b", "prod_1")).blocking
      ).toHaveLength(2)
      expect((await failure(set("acstore_a", "fr-FR", "missing"))).code).toBe(
        "locale_not_in_store"
      )
      expect(
        (await failure(set("acstore_none", "nl-NL", "missing"))).code
      ).toBe("store_not_found")
      expect(
        (
          await failure(
            service.listLocalisation("acstore_a", { status: "nope" as any })
          )
        ).code
      ).toBe("invalid_request")
      expect(
        (
          await service.listLocalisation("acstore_a", {
            locale: "de-DE",
            status: "machine_draft",
          })
        ).count
      ).toBe(1)
    })

    it("the migration's triggers make store_registry_event append-only", async () => {
      await create()
      const sql = (q: string) => MikroOrmWrapper.forkManager().execute(q, [])
      for (const q of EVENT_APPEND_ONLY_UP) await sql(q)
      try {
        const [{ count }] = await sql(
          `select count(*)::int as count from "store_registry_event"`
        )
        expect(count).toBeGreaterThan(0)
        await expect(
          sql(`update "store_registry_event" set "actor_id" = 'x'`)
        ).rejects.toThrow(/store_registry_event_append_only/)
        await expect(sql(`delete from "store_registry_event"`)).rejects.toThrow(
          /store_registry_event_append_only/
        )
        // Inserts still work: normal flows append.
        await service.changeStatus("acstore_a", "staging", admin)
      } finally {
        for (const q of EVENT_APPEND_ONLY_DOWN) await sql(q)
      }
    })
  },
})
