import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { seedDemo } from "../../src/scripts/seed-demo"
import { OPS_EXCEPTION_MODULE } from "../../src/modules/ops-exception"
import { FINANCE_LEDGER_MODULE } from "../../src/modules/finance-ledger"
import { SUPPORT_MODULE } from "../../src/modules/support"
import { SUPPLIER_ORDER_MODULE } from "../../src/modules/supplier-order"
import {
  GOVERNANCE_PORT_KEY,
  type AuthorizeRequest,
} from "../../src/lib/ops/governance-port"

/**
 * Cross-store isolation (brief AG-014-01 deliverable 4, contract 1.6 and
 * 11): two stores provisioned through the registry; for every store-scoped
 * area that exists today a record of store B is 404 under store A, cannot
 * be changed from store A, and never appears in store A's lists.
 *
 * Store key per area (lead decision 2026-12-11): wave 1 routes take the
 * sales channel id (contract 2.3 stand-in); registry routes take the
 * store_profile id in the path. The registry entry holds both.
 *
 * Campaigns (PROMPT-013 wave 2) have no module yet: listed as todo.
 * Everything here is SIMULATED data written through the modules' own
 * service methods; no external call is made.
 */

applyTestEnv()
for (const k of [
  "STORES",
  "FINANCE",
  "EXCEPTIONS",
  "SUPPORT",
  "SUPPLIER_ORDERS",
  "GOVERNANCE",
  "MARKETING",
  "PRIVACY",
])
  process.env[`${k}_ADMIN_RATE_LIMIT`] = "1000"
jest.setTimeout(240 * 1000)

type Store = { store_id: string; channel: string }

const spec = (name: string, market: "nl" | "de") => ({
  name,
  brand: `${name} brand`,
  niche: "isolation test",
  markets: [market],
  languages: [market === "nl" ? "nl-NL" : "de-DE"],
  currencies: ["eur"],
  storefront_url: "http://localhost:8000",
  policy_refs: {
    terms: "t-v1",
    privacy: "p-v1",
    returns: "r-v1",
    imprint: "i-v1",
  },
})

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let A: Store
    let B: Store
    const ok = { validateStatus: () => true }
    const get = (p: string, extra: Record<string, string> = {}) =>
      api.get(p, { ...ok, headers: { ...admin.headers, ...extra } })
    const post = (p: string, b: unknown, extra: Record<string, string> = {}) =>
      api.post(p, b, { ...ok, headers: { ...admin.headers, ...extra } })
    const ids = (rows: { id: string }[]) => rows.map((r) => r.id)

    /** B's record: 404 under A, and A's list holds A's record but never B's. */
    async function expectIsolated(
      area: string,
      r: {
        list: () => Promise<any[]>
        getB: () => Promise<{ status: number }>
        aId: string
        bId: string
      }
    ) {
      const rows = await r.list()
      expect([
        area,
        ids(rows).includes(r.aId),
        ids(rows).includes(r.bId),
      ]).toEqual([area, true, false])
      expect([area, (await r.getB()).status]).toEqual([area, 404])
    }

    beforeAll(async () => {
      container = getContainer()
      await seedDemo(container)
    })

    beforeEach(async () => {
      container = getContainer()
      const users = container.resolve(Modules.USER)
      const [u] = await users.listUsers({ email: "isolation@example.test" })
      const user =
        u ?? (await users.createUsers({ email: "isolation@example.test" }))
      admin = {
        headers: {
          authorization: `Bearer ${generateJwtToken(
            {
              actor_id: user.id,
              actor_type: "user",
              auth_identity_id: "authid_test",
              app_metadata: { user_id: user.id },
            },
            { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
          )}`,
        },
      }
      const make = async (
        name: string,
        market: "nl" | "de"
      ): Promise<Store> => {
        const res = await post("/admin/ac/store-registry", {
          spec: spec(name, market),
        })
        expect([res.status, res.data.code]).toEqual([201, undefined])
        expect(res.data.store.sales_channel_id).toBe(
          res.data.profile.sales_channel_id
        )
        return {
          store_id: res.data.store.store_id,
          channel: res.data.profile.sales_channel_id,
        }
      }
      A = await make("Isolation A", "nl")
      B = await make("Isolation B", "de")
    })

    async function order(store: Store, amount: number) {
      const o: any = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: store.channel,
        items: [{ title: "Simulated item", quantity: 1, unit_price: amount }],
      } as any)
      return o.id as string
    }

    it("orders: store A never sees or traces store B's orders", async () => {
      const a = await order(A, 10)
      const b = await order(B, 20)
      await expectIsolated("orders", {
        list: async () =>
          (await get(`/admin/ac/store-registry/${A.store_id}/orders`)).data
            .orders,
        getB: () => get(`/admin/ac/store-registry/${A.store_id}/orders/${b}`),
        aId: a,
        bId: b,
      })
      // the supplier-order trace of B's order under A's scope is empty (no B rows leak)
      const svc = container.resolve(SUPPLIER_ORDER_MODULE) as any
      await svc.createFromRouting(routed(B, b, "sup_iso_b"))
      const own = await get(
        `/admin/ac/supplier-orders/orders/${b}/trace?store_id=${B.channel}`
      )
      expect([
        own.status,
        JSON.stringify(own.data).includes("sup_iso_b"),
      ]).toEqual([200, true])
      const trace = await get(
        `/admin/ac/supplier-orders/orders/${b}/trace?store_id=${A.channel}`
      )
      expect([200, 404]).toContain(trace.status)
      if (trace.status === 200)
        expect(trace.data.trace.supplier_orders).toEqual([])
      expect(JSON.stringify(trace.data)).not.toContain("sup_iso_b")
    })

    const routed = (store: Store, order_id: string, supplier_id: string) => ({
      order_id,
      store_id: store.channel,
      destination_country: "NL",
      currency: "eur",
      routing: {
        status: "routed",
        groups: [
          {
            supplier_id,
            lines: [
              {
                order_line_id: `line_${supplier_id}`,
                supplier_variant_ref: `REF-${supplier_id}`,
                quantity: 1,
                expected_cost_minor: 500,
                currency: "eur",
              },
            ],
          },
        ],
      },
      order_lines: [
        {
          order_line_id: `line_${supplier_id}`,
          variant_id: `variant_${supplier_id}`,
        },
      ],
      connectors: { [supplier_id]: { id: "simulation", kind: "simulation" } },
      actor: { type: "admin", id: "isolation_spec" },
    })

    it("supplier orders: 404, immutable and absent from lists across stores", async () => {
      const svc = container.resolve(SUPPLIER_ORDER_MODULE) as any
      const a = (await svc.createFromRouting(routed(A, "order_iso_a", "sup_a")))
        .supplier_orders[0]
      const b = (await svc.createFromRouting(routed(B, "order_iso_b", "sup_b")))
        .supplier_orders[0]
      const S = "/admin/ac/supplier-orders"
      await expectIsolated("supplier orders", {
        list: async () =>
          (await get(`${S}?store_id=${A.channel}`)).data.supplier_orders,
        getB: () => get(`${S}/${b.id}?store_id=${A.channel}`),
        aId: a.id,
        bId: b.id,
      })
      for (const action of ["reset", "submit", "sync", "reconcile"]) {
        const res = await post(`${S}/${b.id}/${action}`, {
          store_id: A.channel,
        })
        expect([action, res.status]).toEqual([action, 404])
      }
      const ship = await post(`${S}/${b.id}/shipments`, {
        store_id: A.channel,
        idempotency_key: "iso-ship-1",
        items: [{ supplier_order_item_id: "soi_x", quantity: 1 }],
      })
      expect(ship.status).toBe(404)
      const still = await get(`${S}/${b.id}?store_id=${B.channel}`)
      expect([still.status, still.data.supplier_order.status]).toEqual([
        200,
        b.status,
      ])
      // control: the same write in B's own scope reaches the state check, not a 404
      const own = await post(`${S}/${b.id}/reset`, { store_id: B.channel })
      expect(own.status).not.toBe(404)
    })

    it("exceptions: 404, immutable and absent from lists across stores", async () => {
      const svc = container.resolve(OPS_EXCEPTION_MODULE) as any
      const base = {
        kind: "tracking_missing",
        severity: "low",
        subject_type: "shipment",
        subject_id: "shp_iso",
        reason_code: "no_tracking",
        evidence: {},
        responsible_role: "operations",
        recommended_action: "ask_supplier",
        retry_eligible: false,
        approval_required: false,
      }
      const a = await svc.open({
        ...base,
        store_id: A.channel,
        dedupe_key: "iso:a",
      })
      const b = await svc.open({
        ...base,
        store_id: B.channel,
        dedupe_key: "iso:b",
      })
      const E = "/admin/ac/exceptions"
      await expectIsolated("exceptions", {
        list: async () =>
          (await get(`${E}?store_id=${A.channel}`)).data.exceptions,
        getB: () => get(`${E}/${b.id}?store_id=${A.channel}`),
        aId: a.id,
        bId: b.id,
      })
      for (const action of ["note", "resolve", "dismiss"]) {
        const res = await post(`${E}/${b.id}/${action}`, {
          store_id: A.channel,
          note_code: "investigated",
        })
        expect([action, res.status]).toEqual([action, 404])
      }
      expect(
        (await get(`${E}/${b.id}?store_id=${B.channel}`)).data.exception.status
      ).toBe("open")
      // control: B's own scope can write it
      expect(
        (
          await post(`${E}/${b.id}/note`, {
            store_id: B.channel,
            note_code: "investigated",
          })
        ).status
      ).toBe(201)
    })

    it("finance ledger and reconciliation runs: 404, immutable and absent across stores", async () => {
      const ledger = container.resolve(FINANCE_LEDGER_MODULE) as any
      const entry = (store: Store, key: string) =>
        ledger.record({
          store_id: store.channel,
          order_id: `order_${key}`,
          kind: "adjustment",
          amount_minor: 100,
          currency: "eur",
          status: "confirmed",
          source: "admin",
          source_ref: key,
          idempotency_key: key,
          occurred_at: new Date().toISOString(),
          recorded_by: "isolation_spec",
        })
      const a = (await entry(A, "iso-led-a")).entry
      const b = (await entry(B, "iso-led-b")).entry
      const F = "/admin/ac/finance"
      const rows = (await get(`${F}/entries?store_id=${A.channel}`)).data
        .entries
      expect([ids(rows).includes(a.id), ids(rows).includes(b.id)]).toEqual([
        true,
        false,
      ])
      const totalsOfB = await get(
        `${F}/entries?store_id=${A.channel}&order_id=order_iso-led-b`
      )
      expect(totalsOfB.data.entries).toEqual([])
      const csv = await get(`${F}/entries.csv?store_id=${A.channel}`)
      expect(csv.status).toBe(200)
      expect(String(csv.data)).not.toContain(b.id)
      const correct = await post(`${F}/entries`, {
        kind: "correction",
        store_id: A.channel,
        corrects_entry_id: b.id,
        amount_minor: -100,
        currency: "eur",
        source_ref: "iso-corr",
        idempotency_key: "iso-corr",
        occurred_at: new Date().toISOString(),
      })
      expect(correct.status).toBe(404)
      const ownCorrect = await post(`${F}/entries`, {
        kind: "correction",
        store_id: B.channel,
        corrects_entry_id: b.id,
        amount_minor: -100,
        currency: "eur",
        source_ref: "iso-corr-b",
        idempotency_key: "iso-corr-b",
        occurred_at: new Date().toISOString(),
      })
      expect(ownCorrect.status).toBe(201)

      const run = await post(`${F}/reconciliations`, {
        store_id: B.channel,
        from: "2026-01-01T00:00:00.000Z",
        to: "2100-01-01T00:00:00.000Z",
      })
      expect(run.status).toBe(201)
      const runId = run.data.run?.id ?? run.data.id
      expect(runId).toBeTruthy()
      expect(
        (await get(`${F}/reconciliations/${runId}?store_id=${A.channel}`))
          .status
      ).toBe(404)
      expect(
        (await get(`${F}/reconciliations/${runId}?store_id=${B.channel}`))
          .status
      ).toBe(200)
    })

    it("support cases: 404, immutable and absent from lists across stores", async () => {
      const svc = container.resolve(SUPPORT_MODULE) as any
      const actor = { type: "admin", id: "isolation_spec" }
      const a = await svc.createCase(
        A.channel,
        { language: "nl", channel: "email", body: "Waar is mijn pakket?" },
        actor
      )
      const b = await svc.createCase(
        B.channel,
        { language: "de", channel: "email", body: "Wo ist mein Paket?" },
        actor
      )
      const C = "/admin/ac/support/cases"
      const hA = { "x-ac-store-id": A.channel }
      await expectIsolated("support cases", {
        list: async () => (await get(C, hA)).data.cases,
        getB: () => get(`${C}/${b.id}`, hA),
        aId: a.id,
        bId: b.id,
      })
      const note = await post(
        `${C}/${b.id}/notes`,
        { body: "note from the wrong store" },
        hA
      )
      expect(note.status).toBe(404)
      const esc = await post(
        `${C}/${b.id}/escalate`,
        { reason_code: "other" },
        hA
      )
      expect([400, 404]).toContain(esc.status)
      const viewB = await get(`${C}/${b.id}`, { "x-ac-store-id": B.channel })
      expect(viewB.status).toBe(200)
      expect(JSON.stringify(viewB.data)).not.toContain(
        "note from the wrong store"
      )
      expect(
        (
          await post(
            `${C}/${b.id}/notes`,
            { body: "own note" },
            { "x-ac-store-id": B.channel }
          )
        ).status
      ).toBe(201)
    })

    it("governance reservations: absent from store A's list and not resolvable from store A", async () => {
      const port = container.resolve(GOVERNANCE_PORT_KEY) as any
      const req = (store: Store, key: string): AuthorizeRequest => ({
        actor: { type: "system", id: "isolation_spec" },
        action: "supplier_order.submit",
        store_id: store.channel,
        market: "nl",
        resource: { type: "supplier_order", id: `so_${key}` },
        effect_mode: "simulation",
        amount_minor: 100,
        currency: "eur",
        data_observed_at: new Date().toISOString(),
        params: {},
        idempotency_key: key,
      })
      for (const [s, k] of [
        [A, "iso-gov-a"],
        [B, "iso-gov-b"],
      ] as const) {
        const auth = await port.authorize(req(s, k))
        expect(auth.decision).toBe("allow")
        await port.confirm({ idempotency_key: k }, { status: "uncertain" })
      }
      const G = "/admin/ac/governance/reservations"
      const listA = (await get(`${G}?store_id=${A.channel}`)).data.reservations
      const listB = (await get(`${G}?store_id=${B.channel}`)).data.reservations
      expect(listA.length).toBeGreaterThan(0)
      expect(listB.length).toBeGreaterThan(0)
      expect(listA.every((r: any) => r.store_id === A.channel)).toBe(true)
      const bRow = listB.find((r: any) => r.store_id === B.channel)
      expect(ids(listA)).not.toContain(bRow.id)
      const resolve = await post(`${G}/${bRow.id}/resolve`, {
        state: "released",
        store_id: A.channel,
      })
      expect(resolve.status).toBe(404)
      const after = (
        await get(`${G}?store_id=${B.channel}`)
      ).data.reservations.find((r: any) => r.id === bRow.id)
      expect(after.state).toBe("uncertain")
      const own = await post(`${G}/${bRow.id}/resolve`, {
        state: "released",
        store_id: B.channel,
      })
      expect(own.status).toBe(200)
    })

    it("store registry: localisation, config, rules and history stay per store", async () => {
      const [p] = await container
        .resolve(Modules.PRODUCT)
        .createProducts([{ title: "Isolation draft product", status: "draft" }])
      const hash = "a".repeat(64)
      const wrote = await post(
        `/admin/ac/store-registry/${B.store_id}/localisation`,
        {
          product_id: p.id,
          locale: "de-DE",
          status: "machine_draft",
          content_hash: hash,
        }
      )
      expect(wrote.status).toBe(200)
      const locA = (
        await get(`/admin/ac/store-registry/${A.store_id}/localisation`)
      ).data.localisation
      expect(locA).toEqual([])
      // B's locale cannot be written through A's path
      const wrong = await post(
        `/admin/ac/store-registry/${A.store_id}/localisation`,
        {
          product_id: p.id,
          locale: "de-DE",
          status: "missing",
        }
      )
      expect([wrong.status, wrong.data.code]).toEqual([
        409,
        "locale_not_in_store",
      ])
      expect(
        (await get(`/admin/ac/store-registry/${B.store_id}/localisation`)).data
          .localisation[0].status
      ).toBe("machine_draft")

      expect(
        (
          await post(`/admin/ac/store-registry/${B.store_id}/supplier-rules`, {
            de: { blocked_supplier_ids: ["sup_secret"] },
          })
        ).status
      ).toBe(200)
      const theme = {
        primary_color: "#abcdef",
        accent_color: "#abcdef",
        background_color: "#ffffff",
        text_color: "#000000",
        font_family: "mono",
        radius_px: 3,
      }
      const legal = {
        terms: "/b/terms",
        privacy: "/b/privacy",
        returns: "/b/returns",
        imprint: "/b/imprint",
      }
      expect(
        (
          await post(
            `/admin/ac/store-registry/${B.store_id}/storefront-config`,
            {
              theme,
              legal_pages: legal,
            }
          )
        ).status
      ).toBe(200)
      const rulesA = (
        await get(`/admin/ac/store-registry/${A.store_id}/supplier-rules`)
      ).data
      expect(JSON.stringify(rulesA)).not.toContain("sup_secret")
      const cfgA = (
        await get(`/admin/ac/store-registry/${A.store_id}/storefront-config`)
      ).data
      for (const leak of [B.store_id, "#abcdef", "/b/terms", "Isolation B"])
        expect(JSON.stringify(cfgA)).not.toContain(leak)
      const evA = (await get(`/admin/ac/store-registry/${A.store_id}/events`))
        .data.events
      expect(evA.length).toBeGreaterThan(0)
      expect(evA.every((e: any) => e.store_id === A.store_id)).toBe(true)
    })

    // B137-08 (IR-W2-139): read paths the generated sweep could not prove.
    it("support queue: store A's escalated case and its text never show under store B", async () => {
      const svc = container.resolve(SUPPORT_MODULE) as any
      const actor = { type: "admin", id: "isolation_spec" }
      const textA = "Isolatie A: mijn pakket kwam beschadigd aan"
      const textB = "Isolation B: Paket kam beschaedigt an"
      const a = await svc.createCase(
        A.channel,
        { language: "nl", channel: "email", body: textA },
        actor
      )
      const b = await svc.createCase(
        B.channel,
        { language: "de", channel: "email", body: textB },
        actor
      )
      for (const [s, c] of [
        [A, a],
        [B, b],
      ] as const)
        expect(
          (
            await post(
              `/admin/ac/support/cases/${c.id}/escalate`,
              { reasons: ["manual_review"] },
              { "x-ac-store-id": s.channel }
            )
          ).status
        ).toBe(200)
      const Q = "/admin/ac/support/queue"
      const qA = await get(Q, { "x-ac-store-id": A.channel })
      const qB = await get(Q, { "x-ac-store-id": B.channel })
      expect([qA.status, qB.status]).toEqual([200, 200])
      // Positive control: each store sees its own case.
      expect(ids(qA.data.queue)).toContain(a.id)
      expect(ids(qB.data.queue)).toContain(b.id)
      expect(ids(qB.data.queue)).not.toContain(a.id)
      expect(ids(qA.data.queue)).not.toContain(b.id)
      expect(JSON.stringify(qB.data)).not.toContain("Isolatie A")
      expect(JSON.stringify(qA.data)).not.toContain("Isolation B")
      expect(qB.data.queue.every((c: any) => c.store_id === B.channel)).toBe(
        true
      )
    })

    it("privacy requests: store A's request is absent from store B's list, 404 and unchangeable under B", async () => {
      const P = "/admin/ac/privacy-requests"
      const hA = { "x-ac-store-id": A.channel }
      const hB = { "x-ac-store-id": B.channel }
      const made = await post(
        P,
        {
          kind: "access",
          email: "isolation.privacy.a@example.test",
          language: "nl",
          details: "Isolatie A: stuur mij mijn gegevens",
        },
        hA
      )
      expect(made.status).toBe(201)
      const aId = made.data.request.id as string
      const listA = await get(P, hA)
      const listB = await get(P, hB)
      expect([listA.status, listB.status]).toEqual([200, 200])
      expect(ids(listA.data.requests)).toContain(aId)
      expect(ids(listB.data.requests)).not.toContain(aId)
      expect(JSON.stringify(listB.data)).not.toContain("isolation.privacy.a")
      expect((await get(`${P}/${aId}`, hB)).status).toBe(404)
      expect((await get(`${P}/${aId}`, hA)).status).toBe(200)
      expect([400, 404]).toContain(
        (await post(`${P}/${aId}/reject`, { reason: "duplicate" }, hB)).status
      )
      expect((await get(`${P}/${aId}`, hA)).data.request.status).toBe(
        made.data.request.status
      )
    })

    it("marketing suppression and consent: a subject suppressed in store A is not suppressed in store B", async () => {
      const key = `msub_${"b1".repeat(32)}`
      const M = "/admin/ac/marketing"
      const hA = { "x-ac-store-id": A.channel }
      const hB = { "x-ac-store-id": B.channel }
      const sup = await post(
        `${M}/suppressions`,
        { subject_key: key, reason: "legal_request" },
        hA
      )
      expect(sup.status).toBe(201)
      const status = async (h: Record<string, string>) => {
        const r = await post(`${M}/consent/status`, { subject_keys: [key] }, h)
        expect(r.status).toBe(200)
        return r.data.subjects[0]
      }
      expect(await status(hA)).toMatchObject({
        subject_key: key,
        suppressed: true,
      })
      expect(await status(hB)).toEqual({
        subject_key: key,
        consent: null,
        suppressed: false,
      })
    })
  },
})
