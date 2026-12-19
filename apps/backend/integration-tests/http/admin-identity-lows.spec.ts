import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"

/**
 * FINAL-09 step 0: the two IR-W2-271 Lows, failing first.
 * L1: a stolen session must not read a pending invite's token from the core
 *     GET routes (the step-up create/resend response is the only place the
 *     token appears).
 * L2: a successful invite or API key step-up writes the two SELF_CONFIRM
 *     audit rows (step_up, confirmed), like every other self-confirm.
 */
applyTestEnv()
jest.setTimeout(120 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    const ok = { validateStatus: () => true }
    const bearer = (t: string) => ({ authorization: `Bearer ${t}` })

    beforeAll(() => {
      container = getContainer()
    })

    /** A real admin with an emailpass password, a JWT and a session cookie. */
    async function admin(email: string, password: string) {
      const reg = await api.post(
        "/auth/user/emailpass/register",
        { email, password },
        ok
      )
      expect(reg.status).toBe(200)
      const user = await container.resolve(Modules.USER).createUsers({ email })
      const authMod = container.resolve(Modules.AUTH)
      const [pi] = await authMod.listProviderIdentities({
        entity_id: email,
        provider: "emailpass",
      })
      await authMod.updateAuthIdentities({
        id: pi.auth_identity_id!,
        app_metadata: { user_id: user.id },
      })
      const jwt = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: pi.auth_identity_id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      const s = await api.post("/auth/session", {}, { headers: bearer(jwt), ...ok })
      expect(s.status).toBe(200)
      const cookie = String(s.headers["set-cookie"] ?? "").split(";")[0]
      return { user, jwt, cookie }
    }

    const selfConfirmRows = async (actor_id: string) =>
      (
        await container
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)("admin_audit")
          .where({ method: "SELF_CONFIRM", actor_id })
          .select("route", "path_ids", "status")
      ).map(
        (r: { route: string; path_ids: string | null; status: number }) => r
      )

    it("core invite GET routes never return a pending invite token (IR-W2-271 L1)", async () => {
      const PASSWORD = "k7#Qm2vL9pXz-pending-token-L1"
      const { cookie, jwt } = await admin("invite-list@example.test", PASSWORD)
      const made = await api.post(
        "/admin/ac/invites",
        { email: "pending-invitee@example.test", password: PASSWORD },
        { headers: { cookie }, ...ok }
      )
      expect(made.status).toBe(200)
      const issued = made.data.invite.token as string
      expect(typeof issued).toBe("string")
      const id = made.data.invite.id as string

      for (const headers of [{ cookie }, bearer(jwt)])
        for (const path of [
          "/admin/invites",
          `/admin/invites/${id}`,
          "/admin/invites?fields=token",
          "/admin/invites?fields=*,token",
          "/admin/invites?fields=%2Btoken",
          `/admin/invites/${id}?fields=token`,
          `/admin/invites/${id}?fields=%2Btoken`,
        ]) {
          const r = await api.get(path, { headers, ...ok })
          // Either refused or answered without the token, never the token.
          const body = JSON.stringify(r.data ?? {})
          expect([path, body.includes(issued)]).toEqual([path, false])
          if (r.status === 200) {
            const rows = r.data.invites ?? [r.data.invite]
            for (const inv of rows)
              expect([path, Object.keys(inv ?? {}).includes("token")]).toEqual([
                path,
                false,
              ])
          }
        }
      // The listing itself still works for the admin screen.
      const list = await api.get("/admin/invites", { headers: { cookie }, ...ok })
      expect(list.status).toBe(200)
      expect(
        list.data.invites.map((i: { id: string }) => i.id)
      ).toContain(id)
    })

    it("successful invite and API key step-ups write SELF_CONFIRM rows (IR-W2-271 L2)", async () => {
      const PASSWORD = "k7#Qm2vL9pXz-audit-step-up-L2"
      const { user, cookie } = await admin("self-confirm-rows@example.test", PASSWORD)
      const routes = async () =>
        (await selfConfirmRows(user.id)).map((r) => r.route).sort()
      expect(await routes()).toEqual([])

      const inv = await api.post(
        "/admin/ac/invites",
        { email: "rows-invitee@example.test", password: PASSWORD },
        { headers: { cookie }, ...ok }
      )
      expect(inv.status).toBe(200)
      const id = inv.data.invite.id as string
      expect(await routes()).toEqual([
        "self_confirmed.invite_create.confirmed",
        "self_confirmed.invite_create.step_up",
      ])

      const resend = await api.post(
        `/admin/ac/invites/${id}/resend`,
        { password: PASSWORD },
        { headers: { cookie }, ...ok }
      )
      expect(resend.status).toBe(200)
      const rows = await selfConfirmRows(user.id)
      // The resend rows name the invite it re-issued.
      expect(
        rows
          .filter((r) => r.path_ids === id)
          .map((r) => r.route)
          .sort()
      ).toEqual([
        "self_confirmed.invite_create.confirmed",
        "self_confirmed.invite_create.step_up",
      ])

      const key = await api.post(
        "/admin/ac/api-keys",
        { title: "rows key", password: PASSWORD },
        { headers: { cookie }, ...ok }
      )
      expect(key.status).toBe(200)
      expect(
        (await routes()).filter((r) => r.startsWith("self_confirmed.api_key_create."))
      ).toEqual([
        "self_confirmed.api_key_create.confirmed",
        "self_confirmed.api_key_create.step_up",
      ])

      // A failed step-up still writes only its step_up_failed row.
      const bad = await api.post(
        "/admin/ac/invites",
        { email: "rows-invitee-2@example.test", password: "not-the-password" },
        { headers: { cookie }, ...ok }
      )
      expect(bad.status).toBe(401)
      const after = await selfConfirmRows(user.id)
      expect(after).toHaveLength(7)
      expect(after.filter((r) => r.route.endsWith(".step_up_failed"))).toHaveLength(1)
      // No secret ever lands in an audit row.
      const raw = JSON.stringify(after)
      expect(raw).not.toContain(PASSWORD)
      for (const secret of [inv.data.invite.token, key.data.api_key?.token])
        if (typeof secret === "string") expect(raw).not.toContain(secret)
    })
  },
})
