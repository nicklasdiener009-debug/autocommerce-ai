import { existsSync } from "node:fs"
import { join } from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  createApiKeysWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from "@medusajs/medusa/core-flows"
import { applyTestEnv, TEST_ENV } from "../../helpers"

/**
 * AG-015-03b phase 2 security review of the PROMPT-009..015 wave 2 packages,
 * proof-of-concept tests against the local Medusa test server and database
 * (docs/org/reports/PROMPT-009-015/security/wave-2-security-review.md).
 *
 * `it.failing` = an open finding: the test states the secure behaviour and
 * fails today, so Jest reports it as passing. When the owning package fixes
 * it, Jest reports "failing test passed" and the fixer makes it a plain `it`.
 * Tests run only when the package they target is in the tree, so the file is
 * safe on main before the wave 2 packages land. Synthetic data only; nothing
 * leaves the machine (mock mailers and adapters, no ack transport).
 */

applyTestEnv()
process.env.SUPPORT_ADMIN_RATE_LIMIT = "1000"
process.env.PRIVACY_ADMIN_RATE_LIMIT = "1000"
process.env.MARKETING_ADMIN_RATE_LIMIT = "1000"
process.env.SUPPORT_CONTACT_IP_RATE_LIMIT = "1000"
process.env.SUPPORT_CONTACT_EMAIL_RATE_LIMIT = "1000"
process.env.TRUSTED_PROXY_HOPS = "1"
jest.setTimeout(240 * 1000)

const SRC = join(__dirname, "../../../src")
const HAS_INTAKE = existsSync(
  join(SRC, "api/store/ac/support/contact/route.ts")
)
const HAS_PRIVACY = existsSync(join(SRC, "modules/privacy-request/service.ts"))
const HAS_MARKETING = existsSync(
  join(SRC, "api/admin/ac/marketing/consent/confirm/route.ts")
)
const ORDER_ACCESS = join(SRC, "modules/order-access")
const itIntake = HAS_INTAKE && HAS_PRIVACY ? it : it.skip
const failingIntake = HAS_INTAKE && HAS_PRIVACY ? it.failing : it.skip
const itMarketing = HAS_MARKETING ? it : it.skip

const CONTACT = "/store/ac/support/contact"
const PRIVACY = "/admin/ac/privacy-requests"
const MARKETING = "/admin/ac/marketing"

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    let apiKey: { headers: Record<string, string> }
    let store = ""
    let publishable = ""
    let ipSeq = 0
    const ok = { validateStatus: () => true }
    const nextIp = () => `203.0.113.${(++ipSeq % 250) + 1}`
    const as = (auth: { headers: Record<string, string> }) => ({
      ...ok,
      headers: { ...auth.headers, "x-ac-store-id": store },
    })
    const contact = (body: Record<string, unknown>) =>
      api.post(CONTACT, body, {
        ...ok,
        headers: {
          "x-publishable-api-key": publishable,
          "x-forwarded-for": nextIp(),
        },
      })
    const pg = () =>
      container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
    const contactsOf = async (email: string) =>
      (
        await pg().raw(
          `select * from intake_contact where email = ? order by created_at`,
          [email]
        )
      ).rows

    /** A guest order in the store, owned by `email`, with its access token. */
    async function guestOrder(email: string) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { ORDER_ACCESS_MODULE } = require(ORDER_ACCESS)
      const cart = await container
        .resolve(Modules.CART)
        .createCarts({ currency_code: "eur", sales_channel_id: store })
      const order = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: store,
        email,
        items: [{ title: "Synthetic item", quantity: 1, unit_price: 1000 }],
      })
      await container.resolve(ContainerRegistrationKeys.LINK).create({
        [Modules.ORDER]: { order_id: order.id },
        [Modules.CART]: { cart_id: cart.id },
      })
      const access = await (
        container.resolve(ORDER_ACCESS_MODULE) as any
      ).issueAccess(cart.id)
      return { id: order.id, ref: access.order_ref, token: access.access_token }
    }

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "security-wave2@example.test" })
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
      const secret = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "security wave 2 secret key",
        type: "secret",
        created_by: user.id,
      })
      apiKey = {
        headers: {
          authorization: `Basic ${Buffer.from(`${secret.token}:`).toString("base64")}`,
        },
      }
      const [channel] = await container
        .resolve(Modules.SALES_CHANNEL)
        .createSalesChannels([{ name: "Security wave 2" }])
      store = channel.id
      const { result } = await createApiKeysWorkflow(container).run({
        input: {
          api_keys: [
            {
              title: "security wave 2 pk",
              type: "publishable",
              created_by: "",
            },
          ],
        },
      })
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: result[0].id, add: [store] },
      })
      publishable = result[0].token
    })

    // ------------------------------------------------------------ AG-010-02

    // Fixed on AG-010-02 7d60798 (IR-W2-01): now a regression guard.
    itIntake(
      "SEC-0915-18 a privacy request is verified only for the address of the order whose token proves it; the victim's contact data survives",
      async () => {
        const victim = "victim-w2@example.test"
        // The victim once wrote to support from their own address.
        expect(
          (
            await contact({
              email: victim,
              language: "en",
              message: "Synthetic question from the victim",
            })
          ).status
        ).toBe(202)
        // The attacker owns a different guest order (own address, own token)
        // and files a deletion request naming the victim's address.
        const own = await guestOrder("attacker-w2@example.test")
        expect(
          (
            await contact({
              email: victim,
              language: "en",
              topic: "privacy_request",
              privacy_kind: "deletion",
              message: "Please delete my data (synthetic)",
              order_ref: own.ref,
              token: own.token,
            })
          ).status
        ).toBe(202)
        const contacts = await contactsOf(victim)
        expect(contacts).toHaveLength(2)
        const list = await api.get(`${PRIVACY}?limit=100`, as(admin))
        expect(list.status).toBe(200)
        const req = list.data.requests.find(
          (r: any) => r.contact_id === contacts[1].id
        )
        expect(req).toBeDefined()
        // Secure behaviour: the order's address is not the request's address.
        expect(req.identity_state).not.toBe("verified_order_token")
        // The admin acts on what the list shows.
        await api.post(`${PRIVACY}/${req.id}/start`, {}, as(admin))
        await api.post(
          `${PRIVACY}/${req.id}/complete`,
          { resolution: "contact_data_erased" },
          as(admin)
        )
        const [first] = (
          await pg().raw(`select * from intake_contact where id = ?`, [
            contacts[0].id,
          ])
        ).rows
        expect(first.erased_at).toBeNull()
        expect(first.email).toBe(victim)
      }
    )

    failingIntake(
      "SEC-0915-23 a secret API key cannot verify a privacy request (decision routes are admin-user only)",
      async () => {
        const created = await api.post(
          PRIVACY,
          {
            kind: "access",
            email: "apikey-w2@example.test",
            language: "en",
            details: "Synthetic access request",
          },
          as(admin)
        )
        expect(created.status).toBe(201)
        const o = await guestOrder("apikey-w2@example.test")
        const r = await api.post(
          `${PRIVACY}/${created.data.request.id}/verify`,
          { order_ref: o.ref, token: o.token },
          as(apiKey)
        )
        expect(r.status).toBe(403)
      }
    )

    itIntake(
      "control: API keys get 403 on privacy start, export, complete and reject",
      async () => {
        const created = await api.post(
          PRIVACY,
          {
            kind: "deletion",
            email: "control-w2@example.test",
            language: "en",
            details: "Synthetic deletion request",
          },
          as(admin)
        )
        const id = created.data.request.id
        for (const p of ["start", "export", "complete", "reject"])
          expect(
            (await api.post(`${PRIVACY}/${id}/${p}`, {}, as(apiKey))).status
          ).toBe(403)
      }
    )

    // ------------------------------------------------------------ AG-013-02

    // Fixed in wave 2 (AG-013-02): now a plain test.
    itMarketing(
      "SEC-0915-21 a secret API key cannot create a confirmed double opt-in consent for someone else's address",
      async () => {
        const signup = await api.post(
          `${MARKETING}/consent/signups`,
          {
            address: "consent-victim-w2@example.test",
            source: "signup_form",
            evidence_ref: "synthetic-form-1",
          },
          as(apiKey)
        )
        const key = signup.data?.subject_key
        const token = signup.data?.simulated_confirmation_token
        if (!key) {
          // Fixed by refusing the signup itself.
          expect(signup.status).toBe(403)
          return
        }
        if (token)
          await api.post(
            `${MARKETING}/consent/confirm`,
            { subject_key: key, token },
            as(apiKey)
          )
        const status = await api.post(
          `${MARKETING}/consent/status`,
          { subject_keys: [key] },
          as(admin)
        )
        expect(status.status).toBe(200)
        expect(status.data.subjects[0].consent).not.toBe("confirmed")
      }
    )
  },
})
