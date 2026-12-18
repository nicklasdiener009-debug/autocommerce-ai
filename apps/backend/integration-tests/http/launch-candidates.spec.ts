import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { STORE_LAUNCH_MODULE } from "../../src/modules/store-launch/setup"

/**
 * GET /admin/ac/launch/candidates on real Medusa (AG-007-23): store scope,
 * authorization and bounds, and that liveness is read per store: a product
 * that store A publishes is still a candidate for store B.
 */

applyTestEnv()
process.env.STORES_ADMIN_RATE_LIMIT = "1000"
process.env.LAUNCH_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(120 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    const ok = { validateStatus: () => true }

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

    const get = (url: string, headers: Record<string, string>) =>
      api.get(url, { ...ok, headers })

    it("scopes liveness to the requesting store", async () => {
      container = getContainer()
      const admin = await token("candidates-admin@example.test")
      const sql = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
      const stock = await api.post(
        "/admin/stock-locations",
        { name: "Main" },
        { headers: admin.headers }
      )
      const mk = async (name: string, market: string) =>
        (
          await api.post(
            "/admin/ac/stores",
            {
              name,
              market,
              locales: [market === "nl" ? "nl-NL" : "de-DE"],
              storefront_url: `http://localhost:8000/${market}`,
              stock_location_id: stock.data.stock_location.id,
            },
            { headers: admin.headers }
          )
        ).data.store.id as string
      const a = await mk("Store A", "nl")
      const b = await mk("Store B", "de")

      for (const n of [1, 2, 3]) {
        await sql.raw(
          `insert into supplier_product_link (id,supplier_id,external_product_id,variants,provenance,data,last_run_id,last_result,last_seen_at,product_id)
           values (?,?,?,'[]','{}','{}','run_1','applied',now(),?)`,
          [`splink_c${n}`, "sup_c", `ext_${n}`, `prod_c${n}`]
        )
        await sql.raw(
          `insert into lifecycle_event (id,link_id,product_id,"to",at,actor_type,actor_id,evidence_ref,rule_version)
           values (?,?,?,5,now(),'system','seed','seed','seed')`,
          [`lcev_c${n}`, `splink_c${n}`, `prod_c${n}`]
        )
      }
      const stores = container.resolve(STORE_LAUNCH_MODULE) as any
      const applied = async (
        link: string,
        store: string,
        approval: string,
        after: unknown
      ) => {
        const state = {
          product_status: "published",
          store: { linked: true, prices: [] },
        }
        const ev = await stores.insertPublicationEvent({
          link_id: link,
          product_id: link.replace("splink", "prod"),
          store_id: store,
          kind: "publish",
          approval_id: approval,
          before: { ...state, store: { linked: false, prices: [] } },
          intended: state,
          actor_type: "admin",
          actor_id: admin.user.id,
        })
        await stores.finishPublicationEvent(ev.id, "applied", after)
      }
      // link 1: live in A only. link 2: an applied event without a store part.
      await applied("splink_c1", a, "appr_c1", {
        product_status: "published",
        store: { linked: true, prices: [] },
      })
      await applied("splink_c2", a, "appr_c2", {})

      const ids = async (store: string) =>
        (
          await get(
            `/admin/ac/launch/candidates?store_id=${store}`,
            admin.headers
          )
        ).data.candidates.map((c: any) => c.link_id)
      expect(await ids(a)).toEqual(["splink_c2", "splink_c3"])
      expect(await ids(b)).toEqual(["splink_c1", "splink_c2", "splink_c3"])

      const page = await get(
        `/admin/ac/launch/candidates?store_id=${b}&limit=2`,
        admin.headers
      )
      expect(page.data.candidates).toHaveLength(2)
      expect(page.data.next_offset).toBe(2)
    })

    it("401 without a token, 403 for a secret API key, 400 and 404 for the store scope, 400 for bad bounds", async () => {
      container = getContainer()
      const admin = await token("candidates-admin2@example.test")
      expect((await api.get("/admin/ac/launch/candidates", ok)).status).toBe(
        401
      )
      const apiKey = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "candidates-test",
        type: "secret",
        created_by: admin.user.id,
      })
      const basic = {
        authorization: `Basic ${Buffer.from(`${apiKey.token}:`).toString("base64")}`,
      }
      expect(
        (await get("/admin/ac/launch/candidates?store_id=x", basic)).status
      ).toBe(403)
      // the token of a user that no longer exists
      const ghost = await token("candidates-ghost@example.test")
      await container.resolve(Modules.USER).deleteUsers([ghost.user.id])
      expect(
        (await get("/admin/ac/launch/candidates?store_id=x", ghost.headers))
          .status
      ).toBe(403)
      const missing = await get("/admin/ac/launch/candidates", admin.headers)
      expect(missing.status).toBe(400)
      expect(missing.data.code).toBe("store_required")
      const unknown = await get(
        "/admin/ac/launch/candidates?store_id=nope",
        admin.headers
      )
      expect(unknown.status).toBe(404)
      for (const q of ["limit=0", "limit=101", "offset=-1", "offset=1000001"])
        expect(
          (
            await get(
              `/admin/ac/launch/candidates?store_id=nope&${q}`,
              admin.headers
            )
          ).status
        ).toBe(400)
    })
  },
})
