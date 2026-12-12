import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { generateJwtToken, Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import { GOVERNANCE_MODULE } from "../../src/modules/governance"
import acAlerts from "../../src/jobs/ac-alerts"
import {
  memoryOutbox,
  resetOutbox,
} from "../../src/modules/notifications/providers/email/memory-outbox"

/**
 * AG-015-21: a triggered rule (a governance pause) shows up in the admin
 * banner route and in the mock owner outbox, once; lifting it recovers.
 */
applyTestEnv()
process.env.MAIL_TRANSPORT = "memory"
process.env.OWNER_ALERT_EMAIL = "owner@example.com"
jest.setTimeout(120 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let admin: { headers: Record<string, string> }
    const ok = { validateStatus: () => true }
    const alertMail = () =>
      memoryOutbox.filter((m) => m.template === "ops-alert")
    const banner = async () =>
      (await api.get("/admin/ac/alerts", { ...ok, ...admin })).data.alerts as {
        rule: string
        key: string
      }[]

    beforeAll(async () => {
      container = getContainer()
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "alerts@example.test" })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            { provider: "emailpass", entity_id: "alerts@example.test" },
          ],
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
      admin = { headers: { authorization: `Bearer ${jwt}` } }
      resetOutbox()
    })

    it("requires admin authentication", async () => {
      expect((await api.get("/admin/ac/alerts", ok)).status).toBe(401)
    })

    it("no alerts while nothing is wrong", async () => {
      await acAlerts(container)
      expect(await banner()).toEqual([])
      expect(alertMail()).toHaveLength(0)
    })

    it("a governance pause appears in the banner and the owner outbox once", async () => {
      const gov = container.resolve<any>(GOVERNANCE_MODULE)
      await gov.setPause(
        { scope: "advertising", reason: "alert_test" },
        { type: "admin", id: "user_alert_test" }
      )
      await acAlerts(container)
      expect(await banner()).toEqual([
        expect.objectContaining({
          rule: "governance_pause",
          key: "advertising",
        }),
      ])
      expect(alertMail()).toHaveLength(1)
      expect(alertMail()[0].to).toBe("owner@example.com")
      expect(alertMail()[0].text).toContain("governance_pause")
      // deduped: a second pass sends nothing more
      await acAlerts(container)
      expect(alertMail()).toHaveLength(1)
      expect(await banner()).toHaveLength(1)
    })

    it("lifting the pause clears the banner", async () => {
      await container
        .resolve<any>(GOVERNANCE_MODULE)
        .liftPause(
          { scope: "advertising", reason: "alert_test_done" },
          { type: "admin", id: "user_alert_test" }
        )
      await acAlerts(container)
      expect(await banner()).toEqual([])
    })
  },
})
