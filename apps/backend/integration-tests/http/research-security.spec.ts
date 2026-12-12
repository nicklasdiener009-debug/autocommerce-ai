import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { PRODUCT_RESEARCH_MODULE } from "../../src/modules/product-research"

/**
 * F-3 research security review (docs/org/reports/PROMPT-005/
 * research-security-review.md): checks of /admin/ac/research/** at main that
 * research.spec.ts does not cover. Synthetic data only.
 */

applyTestEnv()
process.env.RESEARCH_ADMIN_RATE_LIMIT = "1000"
jest.setTimeout(120 * 1000)

const BASE = "/admin/ac/research"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let candidateId: string
    const ok = { validateStatus: () => true }

    async function userToken(email: string) {
      const user = await container.resolve(Modules.USER).createUsers({ email })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [{ provider: "emailpass", entity_id: email }],
          app_metadata: { user_id: user.id },
        })
      const token = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      return { user, headers: { authorization: `Bearer ${token}` } }
    }

    beforeAll(async () => {
      container = getContainer()
      admin = { headers: (await userToken("sec-admin@example.test")).headers }
      const c = await container
        .resolve<any>(PRODUCT_RESEARCH_MODULE)
        .createResearchCandidates({
          link_id: "sec_link_1",
          product_id: "sec_prod_1",
          supplier_id: "sec_sup",
          status: "candidate",
        })
      candidateId = c.id
    })

    // RS-L1 (fixed): a deleted admin user's still-valid token cannot record
    // an assumption or run any other research write; approvals re-check the
    // user too (lifecycle decideApproval). A secret API key is still allowed.
    it("RS-L1: a deleted admin user gets 403 on every research write; a secret key still writes", async () => {
      const gone = await userToken("sec-gone@example.test")
      await container.resolve(Modules.USER).deleteUsers([gone.user.id])
      const writes: [string, unknown][] = [
        [
          `/candidates/${candidateId}/assumptions`,
          { key: "cost_vat_basis", value: "net" },
        ],
        ["/candidates/generate", {}],
        ["/candidates/score", { candidate_ids: [candidateId] }],
        ["/reports", { candidate_ids: [candidateId] }],
      ]
      for (const [p, b] of writes) {
        const r = await api.post(`${BASE}${p}`, b, { ...ok, ...gone })
        expect([p, r.status, r.data.code]).toEqual([p, 403, "forbidden"])
      }
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "research security test key",
        type: "secret",
        created_by: "sec-test",
      })
      const apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
        },
      }
      const gen = await api.post(
        `${BASE}/candidates/generate`,
        {},
        {
          ...ok,
          ...apiKey,
        }
      )
      expect(gen.status).toBe(200)
      const rep = await api.post(
        `${BASE}/reports`,
        { candidate_ids: [candidateId] },
        { ...ok, ...apiKey }
      )
      expect(rep.status).toBe(201)
      // LOW from IR-W2-23: the text rendering is never sniffed as HTML.
      const text = await api.get(
        `${BASE}/reports/${rep.data.report.id}?format=text`,
        { ...ok, ...admin }
      )
      expect(text.status).toBe(200)
      expect(text.headers["content-type"]).toMatch(/^text\/plain/)
      expect(text.headers["x-content-type-options"]).toBe("nosniff")
    })

    // Runs last: it exhausts the shared per-IP research limiter.
    it("the research limiter covers every research route, nested ones included", async () => {
      const routes: [string, string][] = [
        ["get", "/candidates"],
        ["post", "/candidates/generate"],
        ["post", "/candidates/score"],
        ["get", `/candidates/${candidateId}`],
        ["post", `/candidates/${candidateId}/assumptions`],
        ["post", "/reports"],
        ["get", "/reports"],
        ["get", "/reports/rrep_x"],
        ["get", "/reports/rrep_x?format=text"],
      ]
      // The limit is read per request; 2 requests use it up.
      process.env.RESEARCH_ADMIN_RATE_LIMIT = "2"
      for (let i = 0; i < 2; i++)
        await api.get(`${BASE}/reports`, { ...ok, ...admin })
      for (const [m, p] of routes) {
        const r =
          m === "get"
            ? await api.get(`${BASE}${p}`, { ...ok, ...admin })
            : await api.post(`${BASE}${p}`, {}, { ...ok, ...admin })
        expect([m, p, r.status]).toEqual([m, p, 429])
      }
      process.env.RESEARCH_ADMIN_RATE_LIMIT = "1000"
    })
  },
})
