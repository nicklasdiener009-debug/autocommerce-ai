import { createHash } from "node:crypto"
import { asValue } from "@medusajs/framework/awilix"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import {
  GOVERNANCE_PORT_KEY,
  type AuthorizeRequest,
  type GovernancePort,
} from "../../src/lib/ops/governance-port"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../src/lib/ops/exception-port"
import { STORE_REGISTRY_MODULE } from "../../src/modules/store-registry"
import { linkProductsToSalesChannelWorkflow } from "@medusajs/medusa/core-flows"
import { storeSetup } from "../../src/modules/store-launch"

/**
 * Store registry admin API (commerce-operations.md 9.2, brief AG-014-01):
 * preview, provisioning on top of store_launch, status changes, governed
 * activation, storefront config, localisation status, store-scoped orders,
 * cross-store report. The real governance module is bound, so
 * `store.activate` (level 0) is denied; the allow path swaps in a fake port
 * for one test and restores the module afterwards. SIMULATED orders only.
 */

applyTestEnv()
process.env.STORE_REGISTRY_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(240 * 1000)

const P = "/admin/ac/store-registry"
const sha = (t: string) => createHash("sha256").update(t).digest("hex")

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

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let ghost: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const get = (p: string, h = admin) => api.get(p, { ...ok, ...h })
    const post = (p: string, b: unknown, h = admin) =>
      api.post(p, b, { ...ok, ...h })

    beforeAll(async () => {
      container = getContainer()
      seed = await seedDemo(container)
    })

    beforeEach(async () => {
      container = getContainer()
      const users = container.resolve(Modules.USER)
      const [u] = await users.listUsers({ email: "stores-routes@example.test" })
      const user =
        u ?? (await users.createUsers({ email: "stores-routes@example.test" }))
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
      admin = bearer(user.id)
      ghost = bearer("user_deleted")
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "stores test key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
    })

    async function provision(name: string, over: Record<string, unknown> = {}) {
      const res = await post(P, { spec: spec(name, over) })
      expect([res.status, res.data.code]).toEqual([201, undefined])
      return res.data as { store: any; profile: any; plan: any }
    }

    async function order(sales_channel_id: string, amount: number) {
      const o: any = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id,
        items: [{ title: "Simulated item", quantity: 1, unit_price: amount }],
      } as any)
      return o.id as string
    }

    describe("auth and validation", () => {
      it("writes need a signed-in admin user; API keys and deleted users get 403", async () => {
        const { store } = await provision("Auth store")
        const writes: [string, unknown][] = [
          [P, { spec: spec("Other") }],
          [`${P}/preview`, { spec: spec("Other") }],
          [`${P}/${store.store_id}/status`, { to: "staging" }],
          [`${P}/${store.store_id}/activate`, { idempotency_key: "k1" }],
          [`${P}/${store.store_id}/storefront-config`, {}],
          [`${P}/${store.store_id}/supplier-rules`, {}],
        ]
        for (const [path, body] of writes)
          for (const who of [apiKey, ghost]) {
            const res = await post(path, body, who)
            expect([path, res.status, res.data.code]).toEqual([
              path,
              403,
              "forbidden",
            ])
          }
        expect((await get(`${P}/${store.store_id}`, apiKey)).status).toBe(200)
        expect((await get(P, { headers: {} })).status).toBe(401)
      })

      it("refuses invalid specs with 400 and unknown stores with 404", async () => {
        for (const over of [
          { markets: ["fr"] },
          { currencies: ["usd"] },
          { currencies: ["eur", "sek"] },
          { languages: ["de-DE"] },
          { policy_refs: { terms: "x" } },
          { storefront: { theme: { primary_color: "red" } } },
          { initial_status: "active" },
          { extra: true },
        ]) {
          const res = await post(`${P}/preview`, { spec: spec("Bad", over) })
          expect([JSON.stringify(over), res.status, res.data.code]).toEqual([
            JSON.stringify(over),
            400,
            "invalid_request",
          ])
        }
        expect((await get(`${P}/acstore_nope`)).status).toBe(404)
        expect((await get(`${P}/bad%20id`)).status).toBe(404)
        expect((await get(`${P}?status=live`)).status).toBe(400)
      })
    })

    describe("preview and provisioning", () => {
      it("previews without writing, then provisions in draft and repeats idempotently", async () => {
        const channels = () =>
          container
            .resolve(Modules.SALES_CHANNEL)
            .listSalesChannels({ name: "Preview store" })
        const preview = await post(`${P}/preview`, {
          spec: spec("Preview store"),
        })
        expect(preview.status).toBe(200)
        expect(preview.data.plan).toMatchObject({
          valid: true,
          already_provisioned: false,
          initial_status: "draft",
        })
        const resources = preview.data.plan.steps.map(
          (s: any) => `${s.resource}:${s.action}`
        )
        expect(resources).toEqual(
          expect.arrayContaining([
            "sales_channel:create",
            "publishable_key:create",
            "price_list:create",
            "store_profile:create",
            "registry_entry:create",
            `region:reuse`,
          ])
        )
        expect(await channels()).toHaveLength(0)

        const first = await provision("Preview store")
        expect(first.store).toMatchObject({
          status: "draft",
          markets: ["nl"],
          brand: "Preview store brand",
          version: 1,
        })
        expect(first.store.store_id).toMatch(/^acstore_/)
        expect(first.profile).toMatchObject({
          id: first.store.store_id,
          publication_enabled: false,
          market: "nl",
        })
        expect(await channels()).toHaveLength(1)

        const again = await post(P, { spec: spec("Preview store") })
        expect([again.status, again.data.store.store_id]).toEqual([
          200,
          first.store.store_id,
        ])
        const preview2 = await post(`${P}/preview`, {
          spec: spec("Preview store"),
        })
        expect(preview2.data.plan).toMatchObject({
          valid: true,
          already_provisioned: true,
        })
        expect(await channels()).toHaveLength(1)

        const clash = await post(P, {
          spec: spec("Preview store", { brand: "Another brand" }),
        })
        expect([clash.status, clash.data.code]).toEqual([
          409,
          "provisioning_invalid",
        ])
        expect(clash.data.problems.map((p: any) => p.code)).toContain(
          "store_exists"
        )

        const staged = await provision("Staged store", {
          initial_status: "staging",
        })
        expect(staged.store.status).toBe("staging")
        const list = await get(`${P}?status=staging`)
        expect(list.data.stores.map((s: any) => s.store_id)).toEqual([
          staged.store.store_id,
        ])
      })

      it("refuses to adopt a sales channel that other keys use or that is the default", async () => {
        const res = await post(P, { spec: spec("AutoCommerce Demo") })
        expect([res.status, res.data.code]).toEqual([
          409,
          "provisioning_invalid",
        ])
        expect(res.data.problems.map((p: any) => p.code)).toContain(
          "channel_shared"
        )
      })

      it("adopts an existing store_profile made by store_launch", async () => {
        const { store } = await storeSetup(container).createStore({
          name: "Legacy store",
          market: "de",
          locales: ["de-DE"],
          storefront_url: "http://localhost:8000",
        })
        expect((await get(`${P}/${store.id}`)).status).toBe(404)
        const preview = await post(`${P}/preview`, {
          spec: spec("Legacy store", { markets: ["de"], languages: ["de-DE"] }),
        })
        expect(preview.data.plan.steps).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              resource: "store_profile",
              action: "reuse",
              id: store.id,
            }),
          ])
        )
        const adopted = await provision("Legacy store", {
          markets: ["de"],
          languages: ["de-DE"],
        })
        expect(adopted.store.store_id).toBe(store.id)
        const view = await get(`${P}/${store.id}`)
        expect([view.status, view.data.setup_problems]).toEqual([200, []])
      })
    })

    describe("status and activation", () => {
      it("moves through plain transitions and refuses active without governance", async () => {
        const { store } = await provision("Status store")
        const id = store.store_id
        const bad = await post(`${P}/${id}/status`, { to: "paused" })
        expect([bad.status, bad.data.code]).toEqual([409, "invalid_transition"])
        const staged = await post(`${P}/${id}/status`, {
          to: "staging",
          expected_version: 1,
        })
        expect([
          staged.status,
          staged.data.store.status,
          staged.data.store.version,
        ]).toEqual([200, "staging", 2])
        const stale = await post(`${P}/${id}/status`, {
          to: "draft",
          expected_version: 1,
        })
        expect([stale.status, stale.data.code]).toEqual([
          409,
          "version_conflict",
        ])
        const direct = await post(`${P}/${id}/status`, { to: "active" })
        expect([direct.status, direct.data.code]).toEqual([
          409,
          "activation_requires_governance",
        ])

        // The real governance module: store.activate is level 0 → denied, nothing changes.
        const denied = await post(`${P}/${id}/activate`, {
          idempotency_key: "act-1",
        })
        expect([denied.status, denied.data.code]).toEqual([
          403,
          "governance_denied",
        ])
        expect((await get(`${P}/${id}`)).data.store.status).toBe("staging")
        const events = (await get(`${P}/${id}/events`)).data.events
        expect(events.map((e: any) => `${e.kind}:${e.to_status}`)).toEqual([
          "status_changed:staging",
          "created:draft",
        ])

        const archived = await post(`${P}/${id}/status`, { to: "archived" })
        expect(archived.data.store.status).toBe("archived")
        const back = await post(`${P}/${id}/status`, { to: "staging" })
        expect([back.status, back.data.code]).toEqual([
          409,
          "invalid_transition",
        ])
      })

      it("activates on allow (fake port), repeats idempotently, pauses and recovers", async () => {
        const original = container.resolve(GOVERNANCE_PORT_KEY)
        const calls: AuthorizeRequest[] = []
        const confirms: unknown[] = []
        let decision: "allow" | "require_approval" = "require_approval"
        const fake: GovernancePort = {
          authorize: async (req) => {
            calls.push(req)
            return decision === "allow"
              ? {
                  decision: "allow",
                  policy_version: "fake-v1",
                  approval_id: "gappr_fake",
                }
              : {
                  decision: "require_approval",
                  policy_version: "fake-v1",
                  reasons: ["level_1"],
                  approval_request_id: "gappr_req",
                }
          },
          confirm: async (ref, outcome) => void confirms.push({ ref, outcome }),
          isPaused: async () => false,
        }
        container.register(GOVERNANCE_PORT_KEY, asValue(fake))
        try {
          const { store, profile } = await provision("Active store", {
            initial_status: "staging",
          })
          const id = store.store_id
          const draftOnly = await provision("Draft only")
          const notReady = await post(
            `${P}/${draftOnly.store.store_id}/activate`,
            { idempotency_key: "x" }
          )
          expect([notReady.status, notReady.data.code]).toEqual([
            409,
            "invalid_transition",
          ])
          expect(calls).toHaveLength(0)

          const pending = await post(`${P}/${id}/activate`, {
            idempotency_key: "act-a",
          })
          expect([
            pending.status,
            pending.data.code,
            pending.data.approval_request_id,
          ]).toEqual([403, "approval_required", "gappr_req"])
          expect((await get(`${P}/${id}`)).data.store.status).toBe("staging")

          decision = "allow"
          const observed = (await get(`${P}/${id}`)).data.store.updated_at
          expect(typeof observed).toBe("string")
          const ok1 = await post(`${P}/${id}/activate`, {
            idempotency_key: "act-a",
            approval_id: "gappr_fake",
          })
          expect([ok1.status, ok1.data.store.status, ok1.data.changed]).toEqual(
            [200, "active", true]
          )
          expect(calls[1]).toMatchObject({
            action: "store.activate",
            store_id: id,
            market: "nl",
            effect_mode: "live",
            resource: { type: "store", id },
            approval_id: "gappr_fake",
            idempotency_key: `store.activate:${id}:act-a`,
            actor: { type: "admin" },
            data_observed_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
          })
          expect(confirms).toEqual([
            {
              ref: { idempotency_key: `store.activate:${id}:act-a` },
              outcome: { status: "succeeded" },
            },
          ])

          const repeat = await post(`${P}/${id}/activate`, {
            idempotency_key: "act-a",
          })
          expect([
            repeat.status,
            repeat.data.store.status,
            repeat.data.changed,
          ]).toEqual([200, "active", false])
          // a repeat returns the first result without asking governance again
          expect(calls).toHaveLength(2)
          expect(confirms).toHaveLength(1)

          // new carts with the store's own key work while it is active
          const pk = (
            await container
              .resolve(Modules.API_KEY)
              .retrieveApiKey(profile.publishable_key_id)
          ).token
          const region_id = Object.values(seed.region_ids)[0]
          const newCart = () =>
            api.post(
              "/store/carts",
              { region_id },
              { ...ok, headers: { "x-publishable-api-key": pk } }
            )
          expect((await newCart()).status).toBe(200)

          const paused = await post(`${P}/${id}/status`, { to: "paused" })
          expect(paused.data.store.status).toBe("paused")
          // pausing closes the sales channel: no new carts
          const refused = await newCart()
          expect(refused.status).toBeGreaterThanOrEqual(400)
          expect(refused.data.cart).toBeUndefined()
          // a repeat of the same status re-runs the disable and succeeds
          const again = await post(`${P}/${id}/status`, { to: "paused" })
          expect([again.status, again.data.store.status]).toEqual([
            200,
            "paused",
          ])
          const recovered = await post(`${P}/${id}/activate`, {
            idempotency_key: "act-b",
          })
          expect([recovered.status, recovered.data.store.status]).toEqual([
            200,
            "active",
          ])
          // recovery re-enables the channel: carts work again
          expect((await newCart()).status).toBe(200)
          const events = (await get(`${P}/${id}/events`)).data.events
          expect(events[0]).toMatchObject({
            to_status: "active",
            from_status: "paused",
            policy_version: "fake-v1",
          })
          // replaying an old key after a later pause is refused, not reported as success
          await post(`${P}/${id}/status`, { to: "paused" })
          const replay = await post(`${P}/${id}/activate`, {
            idempotency_key: "act-b",
          })
          expect([replay.status, replay.data.code]).toEqual([
            409,
            "idempotency_key_reused",
          ])
          // a governance confirm failure after the change does not undo or misreport it
          fake.confirm = async () => {
            throw new Error("confirm unavailable")
          }
          const despite = await post(`${P}/${id}/activate`, {
            idempotency_key: "act-c",
          })
          expect([despite.status, despite.data.store.status]).toEqual([
            200,
            "active",
          ])
        } finally {
          container.register(GOVERNANCE_PORT_KEY, asValue(original))
        }
      })

      it("fails closed when the sales channel or the registry write fails (IR-W2-29)", async () => {
        const originals = {
          gov: container.resolve(GOVERNANCE_PORT_KEY),
          exc: container.resolve(EXCEPTION_PORT_KEY),
          sc: container.resolve(Modules.SALES_CHANNEL),
          reg: container.resolve(STORE_REGISTRY_MODULE),
        }
        const sc = originals.sc as any
        const exceptions = new RecordingExceptionPort()
        const fake: GovernancePort = {
          authorize: async () => ({
            decision: "allow",
            policy_version: "fake-v1",
            approval_id: "gappr_fake",
          }),
          confirm: async () => undefined,
          isPaused: async () => false,
        }
        // a proxy that delegates to the real service except for one method
        const override = (key: string, target: any, method: string, fn: any) =>
          container.register(
            key,
            asValue(
              new Proxy(target, {
                get(t, k) {
                  if (k === method) return fn
                  const v = Reflect.get(t, k, t)
                  return typeof v === "function" ? v.bind(t) : v
                },
              })
            )
          )
        const restore = () => {
          container.register(Modules.SALES_CHANNEL, asValue(originals.sc))
          container.register(STORE_REGISTRY_MODULE, asValue(originals.reg))
        }
        const failChannel = (when: (d: boolean) => boolean) =>
          override(
            Modules.SALES_CHANNEL,
            sc,
            "updateSalesChannels",
            async (id: string, data: { is_disabled: boolean }) => {
              if (when(data.is_disabled))
                throw new Error("sales channel unavailable")
              return sc.updateSalesChannels(id, data)
            }
          )
        const failRegistry = (method: string) =>
          override(STORE_REGISTRY_MODULE, originals.reg, method, async () => {
            throw new Error("registry unavailable")
          })
        const disabled = async (channel: string) =>
          (await sc.retrieveSalesChannel(channel)).is_disabled
        const status = async (id: string) =>
          (await get(`${P}/${id}`)).data.store.status
        container.register(GOVERNANCE_PORT_KEY, asValue(fake))
        container.register(EXCEPTION_PORT_KEY, asValue(exceptions))
        try {
          const { store, profile } = await provision("Fail closed", {
            initial_status: "staging",
          })
          const id = store.store_id
          const ch = profile.sales_channel_id
          const act = await post(`${P}/${id}/activate`, {
            idempotency_key: "fc-a",
          })
          expect(act.data.store.status).toBe("active")

          // 1. the channel cannot be closed: nothing changes, no live paused store
          failChannel(() => true)
          const noClose = await post(`${P}/${id}/status`, { to: "paused" })
          expect(noClose.status).toBeGreaterThanOrEqual(500)
          restore()
          expect([await status(id), await disabled(ch)]).toEqual([
            "active",
            false,
          ])
          expect(exceptions.opened).toHaveLength(0)

          // 2. the status write fails and the channel cannot be reopened:
          // partial failure, the channel stays closed, an exception is opened
          failRegistry("changeStatus")
          failChannel((d) => !d)
          const partial = await post(`${P}/${id}/status`, { to: "paused" })
          restore()
          expect([
            partial.status,
            partial.data.code,
            partial.data.registry_status,
            partial.data.exception_id,
          ]).toEqual([409, "store_partial_failure", "active", "exc_1"])
          expect([await status(id), await disabled(ch)]).toEqual([
            "active",
            true,
          ])
          expect(exceptions.opened[0]).toMatchObject({
            kind: "reconciliation_discrepancy",
            reason_code: "channel_closed_status_unchanged",
            store_id: ch,
            subject_id: id,
          })

          // 2b. the status write fails but the reopen works: the original error, channel open again
          failRegistry("changeStatus")
          const reopened = await post(`${P}/${id}/status`, { to: "paused" })
          restore()
          expect(reopened.status).toBeGreaterThanOrEqual(500)
          // the channel was already closed before this call, so it stays closed
          expect([await status(id), await disabled(ch)]).toEqual([
            "active",
            true,
          ])
          await sc.updateSalesChannels(ch, { is_disabled: false })
          failRegistry("changeStatus")
          const reopened2 = await post(`${P}/${id}/status`, { to: "paused" })
          restore()
          expect(reopened2.status).toBeGreaterThanOrEqual(500)
          expect([await status(id), await disabled(ch)]).toEqual([
            "active",
            false,
          ])

          // 3. activation fails after the channel was reopened and the
          // re-close fails too: logged and an exception, not swallowed
          const paused = await post(`${P}/${id}/status`, { to: "paused" })
          expect([paused.data.store.status, await disabled(ch)]).toEqual([
            "paused",
            true,
          ])
          failRegistry("activate")
          failChannel((d) => d)
          const failedAct = await post(`${P}/${id}/activate`, {
            idempotency_key: "fc-b",
          })
          restore()
          expect(failedAct.status).toBeGreaterThanOrEqual(500)
          expect(await status(id)).toBe("paused")
          expect(exceptions.opened.map((e) => e.reason_code)).toContain(
            "channel_open_store_paused"
          )
          await sc.updateSalesChannels(ch, { is_disabled: true })

          // 4. back to staging with a failing reopen: partial failure + exception
          failChannel((d) => !d)
          const stuck = await post(`${P}/${id}/status`, { to: "staging" })
          restore()
          expect([
            stuck.status,
            stuck.data.code,
            stuck.data.registry_status,
          ]).toEqual([409, "store_partial_failure", "staging"])
          expect(exceptions.opened.map((e) => e.reason_code)).toContain(
            "channel_not_reopened"
          )
          expect(await disabled(ch)).toBe(true)
          // a staging repeat reopens the channel this store's pause closed
          const retry = await post(`${P}/${id}/status`, { to: "staging" })
          expect([retry.status, await disabled(ch)]).toEqual([200, false])

          // 5. a staging repeat never reopens a channel this store did not close
          const other = await provision("Closed elsewhere", {
            initial_status: "staging",
          })
          const och = other.profile.sales_channel_id
          await sc.updateSalesChannels(och, { is_disabled: true })
          const rep = await post(`${P}/${other.store.store_id}/status`, {
            to: "staging",
          })
          expect([rep.status, await disabled(och)]).toEqual([200, true])
        } finally {
          restore()
          container.register(GOVERNANCE_PORT_KEY, asValue(originals.gov))
          container.register(EXCEPTION_PORT_KEY, asValue(originals.exc))
        }
      })
    })

    describe("storefront config, supplier rules and localisation", () => {
      it("serves only the store's own allow-listed settings", async () => {
        const a = await provision("Config A")
        const b = await provision("Config B", {
          markets: ["de"],
          languages: ["de-DE"],
          niche: "secret niche",
        })
        const set = await post(`${P}/${b.store.store_id}/storefront-config`, {
          theme: {
            primary_color: "#112233",
            accent_color: "#445566",
            background_color: "#ffffff",
            text_color: "#000000",
            font_family: "serif",
            radius_px: 4,
          },
          legal_pages: {
            terms: "/legal/agb",
            privacy: "/legal/datenschutz",
            returns: "/legal/widerruf",
            imprint: "/legal/impressum",
          },
        })
        expect(set.status).toBe(200)
        const bad = await post(`${P}/${b.store.store_id}/storefront-config`, {
          theme: { primary_color: "javascript:x" },
        })
        expect([bad.status, bad.data.code]).toEqual([400, "invalid_request"])

        const cfgA = (await get(`${P}/${a.store.store_id}/storefront-config`))
          .data.storefront_config
        expect(Object.keys(cfgA).sort()).toEqual([
          "brand",
          "currencies",
          "default_locale",
          "legal_pages",
          "locales",
          "markets",
          "status",
          "store_id",
          "theme",
        ])
        expect(cfgA).toMatchObject({
          store_id: a.store.store_id,
          brand: "Config A brand",
          locales: ["nl-NL"],
        })
        const text = JSON.stringify(cfgA)
        for (const leak of [
          b.store.store_id,
          "Config B",
          "#112233",
          "/legal/agb",
          "kitchen tools",
          "terms-v1",
          a.profile.publishable_key_id,
          a.profile.price_list_id,
        ])
          expect(text).not.toContain(leak)
      })

      it("the store route serves each publishable key only its own store's config", async () => {
        const a = await provision("Front A", { initial_status: "staging" })
        const b = await provision("Front B", {
          markets: ["de"],
          languages: ["de-DE"],
          initial_status: "staging",
        })
        const draft = await provision("Front draft")
        const keys = container.resolve(Modules.API_KEY)
        const token = async (id: string) =>
          (await keys.retrieveApiKey(id)).token
        const front = (key: string, query = "") =>
          api.get(`/store/ac/storefront-config${query}`, {
            ...ok,
            headers: { "x-publishable-api-key": key },
          })
        const ra = await front(await token(a.profile.publishable_key_id))
        const rb = await front(
          await token(b.profile.publishable_key_id),
          `?store_id=${a.store.store_id}`
        )
        expect([ra.status, ra.data.storefront_config.store_id]).toEqual([
          200,
          a.store.store_id,
        ])
        // a query parameter never picks the store: B's key gets B's config
        expect([rb.status, rb.data.storefront_config.store_id]).toEqual([
          200,
          b.store.store_id,
        ])
        // a draft store is not served
        expect(
          (await front(await token(draft.profile.publishable_key_id))).status
        ).toBe(404)
        expect(JSON.stringify(ra.data)).not.toContain(b.store.store_id)
        expect(JSON.stringify(ra.data)).not.toContain("Front B")
        // the seeded demo key's channel has no registry entry; a two-channel key is refused
        expect((await front(seed.publishable_key)).status).toBe(404)
        const [two] = await keys.createApiKeys([
          { title: "two channels", type: "publishable", created_by: "" },
        ])
        const { linkSalesChannelsToApiKeyWorkflow } =
          await import("@medusajs/medusa/core-flows")
        await linkSalesChannelsToApiKeyWorkflow(container).run({
          input: {
            id: two.id,
            add: [a.profile.sales_channel_id, b.profile.sales_channel_id],
          },
        })
        const both = await front(two.token)
        expect([both.status, both.data.code]).toEqual([
          400,
          "publishable_key_scope_invalid",
        ])
        await post(`${P}/${a.store.store_id}/status`, { to: "archived" })
        expect(
          (await front(await token(a.profile.publishable_key_id))).status
        ).toBe(404)
        expect((await api.get("/store/ac/storefront-config", ok)).status).toBe(
          400
        )
      })

      it("keeps supplier rules to the store's markets", async () => {
        const { store } = await provision("Rules store")
        const set = await post(`${P}/${store.store_id}/supplier-rules`, {
          nl: { blocked_supplier_ids: ["sup_b", "sup_a", "sup_b"] },
        })
        expect(set.data.supplier_rules).toEqual({
          nl: { blocked_supplier_ids: ["sup_a", "sup_b"] },
        })
        const other = await post(`${P}/${store.store_id}/supplier-rules`, {
          de: { blocked_supplier_ids: [] },
        })
        expect([other.status, other.data.code]).toEqual([
          400,
          "invalid_request",
        ])
      })

      it("never treats machine drafts as publishable; only an admin reviews the exact draft", async () => {
        const { store } = await provision("Locale store", {
          markets: ["nl", "de"],
          languages: ["nl-NL", "de-DE"],
        })
        const id = store.store_id
        const product = seed.product_handles[0]
        const [p] = await container
          .resolve(Modules.PRODUCT)
          .listProducts({ handle: product }, { take: 1 })
        const L = `${P}/${id}/localisation`
        // the seeded product is sold in the demo channel only: not this store's product
        const foreign = await post(L, {
          product_id: p.id,
          locale: "nl-NL",
          status: "missing",
        })
        expect([foreign.status, foreign.data.code]).toEqual([
          409,
          "product_not_in_store",
        ])
        await linkProductsToSalesChannelWorkflow(container).run({
          input: { id: store.sales_channel_id, add: [p.id] },
        })
        // an unlinked draft product is allowed
        const [draftProduct] = await container
          .resolve(Modules.PRODUCT)
          .createProducts([{ title: "Draft product (test)", status: "draft" }])
        expect(
          (
            await post(L, {
              product_id: draftProduct.id,
              locale: "nl-NL",
              status: "missing",
            })
          ).status
        ).toBe(200)
        const gate = async () =>
          (await get(`${L}/gate?product_id=${p.id}`)).data.gate

        expect(await gate()).toMatchObject({
          publishable: false,
          blocking: [
            { locale: "nl-NL", status: "missing" },
            { locale: "de-DE", status: "missing" },
          ],
        })
        const draft = await post(
          L,
          {
            product_id: p.id,
            locale: "nl-NL",
            status: "machine_draft",
            content_hash: sha("tekst v1"),
          },
          apiKey
        )
        expect([draft.status, draft.data.localisation.updated_by_type]).toEqual(
          [200, "system"]
        )
        const keyReview = await post(
          L,
          {
            product_id: p.id,
            locale: "nl-NL",
            status: "reviewed",
            content_hash: sha("tekst v1"),
          },
          apiKey
        )
        expect([keyReview.status, keyReview.data.code]).toEqual([
          403,
          "forbidden",
        ])
        const stale = await post(L, {
          product_id: p.id,
          locale: "nl-NL",
          status: "reviewed",
          content_hash: sha("tekst v0"),
        })
        expect([stale.status, stale.data.code]).toEqual([409, "review_stale"])
        const reviewed = await post(L, {
          product_id: p.id,
          locale: "nl-NL",
          status: "reviewed",
          content_hash: sha("tekst v1"),
        })
        expect([reviewed.status, reviewed.data.localisation.status]).toEqual([
          200,
          "reviewed",
        ])
        expect(await gate()).toMatchObject({
          publishable: false,
          blocking: [{ locale: "de-DE", status: "missing" }],
        })

        await post(L, {
          product_id: p.id,
          locale: "de-DE",
          status: "machine_draft",
          content_hash: sha("text v1"),
        })
        await post(L, {
          product_id: p.id,
          locale: "de-DE",
          status: "reviewed",
          content_hash: sha("text v1"),
        })
        expect((await gate()).publishable).toBe(true)
        // a new draft resets the review
        await post(
          L,
          {
            product_id: p.id,
            locale: "de-DE",
            status: "machine_draft",
            content_hash: sha("text v2"),
          },
          apiKey
        )
        expect(await gate()).toMatchObject({
          publishable: false,
          blocking: [{ locale: "de-DE", status: "machine_draft" }],
        })

        const wrongLocale = await post(L, {
          product_id: p.id,
          locale: "fr-FR",
          status: "missing",
        })
        expect([wrongLocale.status, wrongLocale.data.code]).toEqual([
          409,
          "locale_not_in_store",
        ])
        const noProduct = await post(L, {
          product_id: "prod_nope",
          locale: "nl-NL",
          status: "missing",
        })
        expect([noProduct.status, noProduct.data.code]).toEqual([
          404,
          "product_not_found",
        ])
        const list = await get(`${L}?status=reviewed`)
        expect(list.data.localisation.map((r: any) => r.locale)).toEqual([
          "nl-NL",
        ])
      })
    })

    describe("store-scoped orders and cross-store report", () => {
      it("lists only the store's orders and compares stores in one currency", async () => {
        const a = await provision("Report A")
        const b = await provision("Report B", {
          markets: ["de"],
          languages: ["de-DE"],
        })
        const a1 = await order(a.profile.sales_channel_id, 10)
        await order(a.profile.sales_channel_id, 5)
        const b1 = await order(b.profile.sales_channel_id, 7)

        const listA = await get(`${P}/${a.store.store_id}/orders`)
        expect(listA.status).toBe(200)
        expect(listA.data.orders.map((o: any) => o.id).sort()).not.toContain(b1)
        expect(listA.data.orders).toHaveLength(2)
        expect(JSON.stringify(listA.data.orders)).not.toMatch(/email|address/)
        expect(
          (await get(`${P}/${a.store.store_id}/orders/${a1}`)).status
        ).toBe(200)
        const cross = await get(`${P}/${a.store.store_id}/orders/${b1}`)
        expect([cross.status, cross.data.code]).toEqual([
          404,
          "order_not_found",
        ])

        const report = await post(`${P}/report`, {
          store_ids: [a.store.store_id, b.store.store_id],
        })
        expect(report.status).toBe(200)
        expect(
          report.data.rows.map((r: any) => [
            r.store_id,
            r.order_count,
            r.revenue_minor,
            r.reporting.comparable,
          ])
        ).toEqual([
          [a.store.store_id, 2, 1500, true],
          [b.store.store_id, 1, 700, true],
        ])
        expect(report.data.total).toMatchObject({
          amount_minor: 2200,
          currency: "eur",
          order_count: 3,
          stores: 2,
        })
        const bad = await post(`${P}/report`, { reporting_currency: "usd" })
        expect(bad.status).toBe(400)
        const unknown = await post(`${P}/report`, {
          store_ids: ["acstore_nope"],
        })
        expect(unknown.status).toBe(404)
      })

      it("scopes the report to the requested stores and reports an empty store as zero", async () => {
        const full = await provision("Report Full")
        const empty = await provision("Report Empty")
        await order(full.profile.sales_channel_id, 9)

        const only = await post(`${P}/report`, {
          store_ids: [empty.store.store_id],
        })
        expect(only.status).toBe(200)
        expect(only.data.rows).toHaveLength(1)
        expect(only.data.rows[0]).toMatchObject({
          store_id: empty.store.store_id,
          order_count: 0,
          revenue_minor: 0,
        })
        expect(only.data.total).toMatchObject({
          amount_minor: 0,
          order_count: 0,
          stores: 1,
        })
        // the other store's order never leaks into the scoped report
        expect(JSON.stringify(only.data)).not.toContain(full.store.store_id)

        const both = await post(`${P}/report`, {
          store_ids: [full.store.store_id, empty.store.store_id],
        })
        expect(
          both.data.rows.map((r: any) => [r.store_id, r.order_count])
        ).toEqual([
          [full.store.store_id, 1],
          [empty.store.store_id, 0],
        ])
        expect(both.data.total).toMatchObject({
          amount_minor: 900,
          order_count: 1,
          stores: 2,
        })
      })
    })
  },
})
