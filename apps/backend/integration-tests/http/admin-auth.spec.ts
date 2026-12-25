import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"

/**
 * Admin auth hardening (B119-03, review IR-W2-105): a removed admin loses
 * every admin route at once (core routes too, bearer and session), the
 * invite flow still works, secret API keys still work, every admin write is
 * audit-logged with identifiers only, and the session cookie lives 8 hours.
 */
applyTestEnv()
jest.setTimeout(120 * 1000)

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    const ok = { validateStatus: () => true }
    const token = (actor_id: string) =>
      generateJwtToken(
        {
          actor_id,
          actor_type: "user",
          auth_identity_id: "authid_test",
          app_metadata: { user_id: actor_id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
    const bearer = (t: string) => ({ authorization: `Bearer ${t}` })

    beforeAll(() => {
      container = getContainer()
    })

    it("refuses a deleted user's bearer token and session on core admin routes", async () => {
      const users = container.resolve(Modules.USER)
      const user = await users.createUsers({ email: "leaver@example.test" })
      const t = token(user.id)
      expect(
        (await api.get("/admin/orders", { headers: bearer(t), ...ok })).status
      ).toBe(200)
      // The dashboard's session, created from the token.
      const s = await api.post(
        "/auth/session",
        {},
        { headers: bearer(t), ...ok }
      )
      expect(s.status).toBe(200)
      const setCookie = String(s.headers["set-cookie"] ?? "")
      const cookie = setCookie.split(";")[0]
      const expires = /Expires=([^;]+)/i.exec(setCookie)?.[1]
      expect(expires).toBeTruthy()
      const life = new Date(expires!).getTime() - Date.now()
      expect(life).toBeGreaterThan(7.9 * 3_600_000)
      expect(life).toBeLessThanOrEqual(8 * 3_600_000 + 60_000)
      expect(
        (await api.get("/admin/users/me", { headers: { cookie }, ...ok }))
          .status
      ).toBe(200)

      await users.deleteUsers([user.id])
      for (const headers of [bearer(t), { cookie }]) {
        const r1 = await api.get("/admin/orders", { headers, ...ok })
        expect(r1.status).toBe(403)
        expect(r1.data.message).toBe("this user no longer exists")
        const r2 = await api.post(
          "/admin/products",
          { title: "x" },
          { headers, ...ok }
        )
        expect(r2.status).toBe(403)
      }
      // An unknown id in a validly signed token is refused the same way.
      expect(
        (
          await api.get("/admin/orders", {
            headers: bearer(token("user_none")),
            ...ok,
          })
        ).status
      ).toBe(403)
    })

    it("keeps the invite accept flow and secret API keys working", async () => {
      // Unregistered identity (no user yet): our guard must not answer 403.
      const unregistered = generateJwtToken(
        {
          actor_id: "",
          actor_type: "user",
          auth_identity_id: "authid_new",
          app_metadata: {},
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1h" }
      )
      const inv = await api.post(
        "/admin/invites/accept?token=bad",
        { first_name: "a", last_name: "b" },
        { headers: bearer(unregistered), ...ok }
      )
      expect(inv.data?.message).not.toBe("this user no longer exists")
      expect(inv.status).not.toBe(403)

      const users = container.resolve(Modules.USER)
      const owner = await users.createUsers({ email: "keys@example.test" })
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "admin auth test key",
        type: "secret",
        created_by: owner.id,
      })
      const basic = {
        authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
      }
      expect(
        (await api.get("/admin/orders", { headers: basic, ...ok })).status
      ).toBe(200)
    })

    it("audit-logs every admin write with identifiers only", async () => {
      const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as {
        info: (m: string) => void
      }
      const lines: string[] = []
      const spy = jest.spyOn(logger, "info").mockImplementation((m: string) => {
        lines.push(String(m))
      })
      try {
        const users = container.resolve(Modules.USER)
        const user = await users.createUsers({ email: "writer@example.test" })
        const t = token(user.id)
        await api.post(
          "/admin/products?secret=hidden",
          { title: "Audit mug", description: "body text never logged" },
          { headers: bearer(t), ...ok }
        )
        await api.get("/admin/orders", { headers: bearer(t), ...ok })
        const audit = lines.filter((l) =>
          l.startsWith("[admin] admin.mutation")
        )
        expect(audit).toHaveLength(1)
        expect(audit[0]).toContain(`actor_type=user actor_id=${user.id}`)
        expect(audit[0]).toContain("method=POST route=admin.products")
        expect(audit[0]).toMatch(/status=\d{3}/)
        expect(audit[0]).not.toContain("hidden")
        expect(audit[0]).not.toContain("Audit mug")
        // B168-04: core admin writes are persisted too, not only logged.
        const audits = container.resolve("admin_audit") as {
          listAdminAudits(f: Record<string, unknown>): Promise<unknown>
        }
        const rows = (await audits.listAdminAudits({ actor_id: user.id })) as {
          method: string
          route: string
        }[]
        expect(rows.map((r) => [r.method, r.route])).toEqual([
          ["POST", "admin.products"],
        ])
        expect(audit[0]).not.toContain("@")
      } finally {
        spy.mockRestore()
      }
    })

    it("refuses unscoped secret API keys on money routes, keeps them elsewhere (B168-04)", async () => {
      const users = container.resolve(Modules.USER)
      const owner = await users.createUsers({ email: "money-key@example.test" })
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "money route test key",
        type: "secret",
        created_by: owner.id,
      })
      const basic = {
        authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
      }
      for (const path of [
        "/admin/orders/order_01KEYTEST000000000000000000/cancel",
        "/admin/payments/pay_01KEYTEST0000000000000000000/refund",
        "/admin/payments/pay_01KEYTEST0000000000000000000/capture",
        // IR-W2-210 M1b: price and stock writes outside the money lock
        "/admin/products",
        "/admin/price-lists",
        "/admin/promotions",
        "/admin/draft-orders",
        "/admin/inventory-items",
        "/admin/reservations",
        "/admin/stock-locations",
        // IR-W2-210 M1a: identity writes (a key could mint an admin)
        "/admin/invites",
        "/admin/api-keys",
        "/admin/users/user_01KEYTEST000000000000000000",
      ]) {
        // Medusa validates a core body before project middlewares (400,
        // nothing written), so these get a valid body to reach the guard.
        const body: Record<string, unknown> =
          {
            "/admin/products": { title: "Key test" },
            "/admin/invites": { email: "minted@example.test" },
            "/admin/api-keys": { title: "minted", type: "secret" },
            "/admin/price-lists": { title: "Key test", description: "x" },
            "/admin/promotions": {
              code: "KEYTEST",
              type: "standard",
              application_method: {
                type: "fixed",
                target_type: "order",
                allocation: "across",
                value: 1,
                currency_code: "eur",
              },
            },
            "/admin/draft-orders": {
              region_id: "reg_01KEYTEST000000000000000000",
              email: "key@example.test",
            },
            "/admin/reservations": {
              location_id: "sloc_01KEYTEST000000000000000000",
              inventory_item_id: "iitem_01KEYTEST00000000000000000",
              quantity: 1,
            },
            "/admin/stock-locations": { name: "Key test" },
          }[path] ?? {}
        const r = await api.post(path, body, { headers: basic, ...ok })
        expect([path, r.status, r.data?.code]).toEqual([
          path,
          403,
          "api_key_not_allowed",
        ])
      }
      // reads with the key still work
      for (const path of ["/admin/orders", "/admin/products", "/admin/invites"])
        expect([
          path,
          (await api.get(path, { headers: basic, ...ok })).status,
        ]).toEqual([path, 200])
      // a named key passes the guard (the order does not exist: not 403)
      process.env.ADMIN_MONEY_API_KEY_IDS = key.id
      try {
        const r = await api.post(
          "/admin/orders/order_01KEYTEST000000000000000000/cancel",
          {},
          { headers: basic, ...ok }
        )
        expect(r.status).not.toBe(403)
        // the money allow-list never opens identity writes
        const invite = await api.post(
          "/admin/invites",
          { email: "minted@example.test" },
          { headers: basic, ...ok }
        )
        expect([invite.status, invite.data?.code]).toEqual([
          403,
          "api_key_not_allowed",
        ])
      } finally {
        delete process.env.ADMIN_MONEY_API_KEY_IDS
      }
    })

    it("a session alone cannot mint a secret API key: password step-up (IR-W2-268 M1)", async () => {
      // The bypass: session -> own secret key -> key requests a launch
      // approval as an "agent" -> session approves it in one step. Minting
      // the key is the step that must need the password.
      const PASSWORD = "k7#Qm2vL9pXz-apikey-step-up"
      const email = "apikey-stepup@example.test"
      const reg = await api.post(
        "/auth/user/emailpass/register",
        { email, password: PASSWORD },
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
      const s = await api.post(
        "/auth/session",
        {},
        { headers: bearer(jwt), ...ok }
      )
      expect(s.status).toBe(200)
      const cookie = String(s.headers["set-cookie"] ?? "").split(";")[0]
      const keys = container.resolve(Modules.API_KEY)
      const secretCount = async () =>
        (await keys.listApiKeys({ type: "secret", title: "laundering key" }))
          .length

      for (const headers of [{ cookie }, bearer(jwt)]) {
        // Medusa's own create route no longer mints secret keys at all.
        const core = await api.post(
          "/admin/api-keys",
          { title: "laundering key", type: "secret" },
          { headers, ...ok }
        )
        expect([core.status, core.data?.code]).toEqual([
          403,
          "secret_key_needs_step_up",
        ])
        const none = await api.post(
          "/admin/ac/api-keys",
          { title: "laundering key" },
          { headers, ...ok }
        )
        expect([none.status, none.data?.code]).toEqual([
          401,
          "step_up_required",
        ])
        const wrong = await api.post(
          "/admin/ac/api-keys",
          { title: "laundering key", password: "not-the-password" },
          { headers, ...ok }
        )
        expect([wrong.status, wrong.data?.code]).toEqual([
          401,
          "step_up_failed",
        ])
      }
      expect(await secretCount()).toBe(0)

      // With the password typed again the admin still creates a key (token
      // shown once), and the password is neither stored nor echoed.
      const good = await api.post(
        "/admin/ac/api-keys",
        { title: "laundering key", password: PASSWORD },
        { headers: { cookie }, ...ok }
      )
      expect(good.status).toBe(200)
      expect(good.data.api_key).toMatchObject({
        title: "laundering key",
        type: "secret",
        created_by: user.id,
      })
      expect(typeof good.data.api_key.token).toBe("string")
      expect(JSON.stringify(good.data)).not.toContain(PASSWORD)
      expect(await secretCount()).toBe(1)

      // A secret key cannot use the step-up route to mint another key.
      const basic = {
        authorization: `Basic ${Buffer.from(`${good.data.api_key.token}:`).toString("base64")}`,
      }
      const byKey = await api.post(
        "/admin/ac/api-keys",
        { title: "laundering key", password: PASSWORD },
        { headers: basic, ...ok }
      )
      expect([byKey.status, byKey.data?.code]).toEqual([403, "forbidden"])
      expect(await secretCount()).toBe(1)

      // Publishable (storefront) keys need no step-up.
      const pub = await api.post(
        "/admin/api-keys",
        { title: "storefront key", type: "publishable" },
        { headers: { cookie }, ...ok }
      )
      expect(pub.status).toBe(200)
    })

    it("a session alone cannot create or resend an admin invite: password step-up (IR-W2-270 M1)", async () => {
      // The bypass: session -> invite (token returned) -> second admin B ->
      // B requests a launch approval -> owner approves it in one step.
      // Creating or re-issuing an invite is the step that must need the password.
      const PASSWORD = "k7#Qm2vL9pXz-invite-step-up"
      const email = "invite-stepup@example.test"
      const reg = await api.post(
        "/auth/user/emailpass/register",
        { email, password: PASSWORD },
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
      const s = await api.post(
        "/auth/session",
        {},
        { headers: bearer(jwt), ...ok }
      )
      expect(s.status).toBe(200)
      const cookie = String(s.headers["set-cookie"] ?? "").split(";")[0]
      const users = container.resolve(Modules.USER)
      const invited = "second-admin@example.test"
      const inviteCount = async () =>
        (await users.listInvites({ email: invited })).length

      for (const headers of [{ cookie }, bearer(jwt)]) {
        // Medusa's own create route no longer issues invites at all.
        const core = await api.post(
          "/admin/invites",
          { email: invited },
          { headers, ...ok }
        )
        expect([core.status, core.data?.code]).toEqual([
          403,
          "invite_needs_step_up",
        ])
        const none = await api.post(
          "/admin/ac/invites",
          { email: invited },
          { headers, ...ok }
        )
        expect([none.status, none.data?.code]).toEqual([
          401,
          "step_up_required",
        ])
        const wrong = await api.post(
          "/admin/ac/invites",
          { email: invited, password: "not-the-password" },
          { headers, ...ok }
        )
        expect([wrong.status, wrong.data?.code]).toEqual([
          401,
          "step_up_failed",
        ])
      }
      expect(await inviteCount()).toBe(0)

      const good = await api.post(
        "/admin/ac/invites",
        { email: invited, password: PASSWORD },
        { headers: { cookie }, ...ok }
      )
      expect(good.status).toBe(200)
      expect(good.data.invite).toMatchObject({ email: invited })
      expect(typeof good.data.invite.token).toBe("string")
      expect(JSON.stringify(good.data)).not.toContain(PASSWORD)
      expect(await inviteCount()).toBe(1)
      const id = good.data.invite.id as string

      // Re-issuing a token (resend) needs the password too.
      const coreResend = await api.post(
        `/admin/invites/${id}/resend`,
        {},
        { headers: { cookie }, ...ok }
      )
      expect([coreResend.status, coreResend.data?.code]).toEqual([
        403,
        "invite_needs_step_up",
      ])
      const resendNone = await api.post(
        `/admin/ac/invites/${id}/resend`,
        {},
        { headers: { cookie }, ...ok }
      )
      expect([resendNone.status, resendNone.data?.code]).toEqual([
        401,
        "step_up_required",
      ])
      const resend = await api.post(
        `/admin/ac/invites/${id}/resend`,
        { password: PASSWORD },
        { headers: { cookie }, ...ok }
      )
      expect(resend.status).toBe(200)
      expect(resend.data.invite.id).toBe(id)
      expect(resend.data.invite.token).not.toBe(good.data.invite.token)
      const missing = await api.post(
        "/admin/ac/invites/invite_01MISSING000000000000000000/resend",
        { password: PASSWORD },
        { headers: { cookie }, ...ok }
      )
      expect(missing.status).toBe(404)

      // A secret key cannot use the step-up routes.
      const key = await container.resolve(Modules.API_KEY).createApiKeys({
        title: "invite step-up key",
        type: "secret",
        created_by: user.id,
      })
      const basic = {
        authorization: `Basic ${Buffer.from(`${key.token}:`).toString("base64")}`,
      }
      for (const path of [
        "/admin/ac/invites",
        `/admin/ac/invites/${id}/resend`,
      ])
        expect([
          path,
          (
            await api.post(
              path,
              { email: invited, password: PASSWORD },
              { headers: basic, ...ok }
            )
          ).status,
        ]).toEqual([path, 403])
      expect(await inviteCount()).toBe(1)
    })

    it("a session cannot mint a password-reset token for any admin (IR-W2-271 H1)", async () => {
      // The bypass: session -> reset token for its own (or another admin's)
      // user -> sets a new password -> passes every step-up. The core route
      // returns the token in the body, so it is refused outright.
      for (const email of ["reset-me@example.test", "reset-other@example.test"])
        expect(
          (
            await api.post(
              "/auth/user/emailpass/register",
              { email, password: "k7#Qm2vL9pXz-reset-step-up" },
              ok
            )
          ).status
        ).toBe(200)
      const users = container.resolve(Modules.USER)
      const me = await users.createUsers({ email: "reset-me@example.test" })
      const other = await users.createUsers({
        email: "reset-other@example.test",
      })
      const t = token(me.id)
      const s = await api.post(
        "/auth/session",
        {},
        { headers: bearer(t), ...ok }
      )
      expect(s.status).toBe(200)
      const cookie = String(s.headers["set-cookie"] ?? "").split(";")[0]
      for (const headers of [{ cookie }, bearer(t)])
        for (const id of [
          me.id,
          other.id,
          "user_01MISSING000000000000000000",
        ]) {
          const r = await api.post(
            `/admin/users/${id}/reset-password`,
            {},
            { headers, ...ok }
          )
          expect([id, r.status, r.data?.code]).toEqual([
            id,
            403,
            "reset_needs_step_up",
          ])
          expect(r.data?.token).toBeUndefined()
        }
    })

    it("refuses weak passwords on register, accepts a strong one (B138-01)", async () => {
      const weak = await api.post(
        "/auth/user/emailpass/register",
        { email: "newadmin@example.test", password: "hunter2" },
        { ...ok }
      )
      expect(weak.status).toBe(400)
      expect(weak.data.code).toBe("weak_password")
      expect(JSON.stringify(weak.data)).not.toContain("hunter2")
      const good = await api.post(
        "/auth/user/emailpass/register",
        { email: "newadmin@example.test", password: "k7#Qm2vL9pXz-long" },
        { ...ok }
      )
      expect(good.status).toBe(200)
      expect(typeof good.data.token).toBe("string")
    })

    it("logout ends the session cookie; session cookie is HttpOnly (B138-01)", async () => {
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "logout@example.test" })
      const t = token(user.id)
      const s = await api.post(
        "/auth/session",
        {},
        { headers: bearer(t), ...ok }
      )
      const setCookie = String(s.headers["set-cookie"] ?? "")
      expect(setCookie).toMatch(/HttpOnly/i)
      const cookie = setCookie.split(";")[0]
      expect(
        (await api.get("/admin/users/me", { headers: { cookie }, ...ok }))
          .status
      ).toBe(200)
      const out = await api.delete("/auth/session", {
        headers: { cookie },
        ...ok,
      })
      expect(out.status).toBe(200)
      // The destroyed session no longer authenticates.
      expect(
        (await api.get("/admin/users/me", { headers: { cookie }, ...ok }))
          .status
      ).toBe(401)
      // KNOWN LIMIT (documented in docs/security/admin-auth.md): a bearer JWT
      // is stateless and stays valid until it expires (default 8 h).
      expect(
        (await api.get("/admin/users/me", { headers: bearer(t), ...ok })).status
      ).toBe(200)
    })

    it("sends no CORS grant to a foreign origin, session cookie or not (CSRF, B138-01)", async () => {
      const r = await api.post(
        "/admin/products",
        { title: "x" },
        {
          headers: {
            origin: "https://evil.example",
            "content-type": "text/plain",
          },
          ...ok,
        }
      )
      expect([400, 401, 415]).toContain(r.status)
      expect(r.headers["access-control-allow-origin"]).toBeUndefined()
    })
  },
})
