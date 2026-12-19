// Admin control-centre smoke (AG-015-34): logs into the Medusa admin UI with
// the E2E admin user and opens every control-centre page. Each page must show
// a main heading, log no console errors and make no failed API calls. The
// wave-2 pages probe read routes that may not exist yet, so a 404 there is
// expected; any other 4xx/5xx fails. A screenshot per page goes to the
// test artefacts. Needs the admin UI served (DISABLE_MEDUSA_ADMIN unset).
import { expect, test, type Page } from "@playwright/test"
import { BACKEND_URL } from "./support/env"

const EMAIL = process.env.E2E_ADMIN_EMAIL ?? ""
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? ""

// Keep in step with apps/backend/src/admin/lib/ac-pages.ts (CC_PAGES).
const PAGES = [
  "/control-centre",
  "/control-centre/exceptions",
  "/control-centre/approvals",
  "/control-centre/budgets",
  "/control-centre/pauses",
  "/control-centre/audit",
  "/control-centre/supplier-orders",
  "/control-centre/finance",
  "/control-centre/chargebacks",
  "/control-centre/support",
  "/control-centre/self-service",
  "/control-centre/launch",
  "/control-centre/wave-2/post-purchase",
  "/control-centre/wave-2/order-ops",
  "/control-centre/wave-2/pricing",
  "/control-centre/wave-2/marketing",
  "/control-centre/wave-2/stores",
  "/control-centre/wave-2/commerce-ceo",
]

test.describe("admin control centre", () => {
  test.skip(!EMAIL || !PASSWORD, "E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD not set")
  test.use({ baseURL: BACKEND_URL })

  async function login(page: Page) {
    // The session cookie is Secure outside development, and express-session
    // only sets it when the request looks like https (production runs behind
    // TLS). Plain-http CI says so with this header; Chrome keeps Secure
    // cookies for localhost.
    await page.context().setExtraHTTPHeaders({ "x-forwarded-proto": "https" })
    await page.goto("/app/login")
    await page.getByRole("textbox", { name: "Email" }).fill(EMAIL)
    await page.getByPlaceholder("Password").fill(PASSWORD)
    await page.getByRole("button", { name: /continue with email/i }).click()
    await page.waitForURL((u) => !u.pathname.endsWith("/login"))
  }

  for (const path of PAGES) {
    test(`opens ${path}`, async ({ page }, info) => {
      await login(page)
      const consoleErrors: string[] = []
      const failed: string[] = []
      const pending: Promise<unknown>[] = []
      const wave2 = path.includes("/wave-2/")
      page.on("console", (m) => {
        if (m.type() === "error") consoleErrors.push(m.text())
      })
      page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`))
      page.on("response", (r) => {
        const s = r.status()
        if (!r.url().startsWith(BACKEND_URL) || s < 400) return
        // Wave-2 pages probe read routes: 404 = not merged yet, 400 = the
        // read needs a store and none is selected (the page says so). The
        // stores area takes no store, so a 400 there is a real failure.
        if (wave2 && s === 404) return
        const entry = `${s} ${r.request().method()} ${new URL(r.url()).pathname}`
        if (wave2 && s === 400 && !path.endsWith("/stores")) {
          // Only a missing-store answer is expected: `store_required`,
          // `store_scope_required` (marketing: x-ac-store-id header) or the
          // wave 2 schema answer `invalid_request` about `store_id`
          // (post-purchase, order-ops, pricing, commerce-ceo; checked on a
          // local backend, B145-02e). Any other 400 is a real failure.
          pending.push(
            r
              .json()
              .then((b: { code?: unknown; message?: unknown }) => {
                const missingStore =
                  b?.code === "store_required" ||
                  b?.code === "store_scope_required" ||
                  (b?.code === "invalid_request" &&
                    typeof b.message === "string" &&
                    b.message.startsWith("store_id:"))
                if (!missingStore) failed.push(entry)
              })
              .catch(() => failed.push(entry))
          )
          return
        }
        failed.push(entry)
      })

      await page.goto(`/app${path}`)
      await expect(
        page.getByRole("heading", { level: 1 }).first()
      ).toBeVisible()
      await page.waitForLoadState("networkidle")
      await page.screenshot({
        path: info.outputPath(`${path.replace(/\//g, "_")}.png`),
        fullPage: true,
      })

      // Console errors that are the browser's echo of an already-listed
      // failed request are not reported twice.
      const errs = consoleErrors.filter(
        (e) => !/Failed to load resource/.test(e)
      )
      expect(errs, "console errors").toEqual([])
      await Promise.all(pending)
      expect(failed, "failed API calls").toEqual([])
    })
  }
})
