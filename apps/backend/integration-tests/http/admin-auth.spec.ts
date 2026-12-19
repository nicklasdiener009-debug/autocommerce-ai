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

    it("lets the dashboard read Medusa's public feature flags before login, nothing else (B171-13)", async () => {
      expect((await api.get("/admin/feature-flags", ok)).status).toBe(200)
      expect((await api.get("/admin/orders", ok)).status).toBe(401)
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
        const audit = lines.filter((l) => l.startsWith("[admin_audit]"))
        expect(audit).toHaveLength(1)
        expect(audit[0]).toContain(`actor_type=user actor_id=${user.id}`)
        expect(audit[0]).toContain("method=POST path=admin.products")
        expect(audit[0]).toMatch(/status=\d{3}/)
        expect(audit[0]).not.toContain("hidden")
        expect(audit[0]).not.toContain("Audit mug")
        expect(audit[0]).not.toContain("@")
      } finally {
        spy.mockRestore()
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
