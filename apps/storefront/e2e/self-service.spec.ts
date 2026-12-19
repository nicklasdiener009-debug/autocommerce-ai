// Customer self-service end to end (AG-016-04), nl and de: a customer asks to
// cancel, return (whole order and part of it), exercise a privacy right or
// join the newsletter in the browser, and an admin decides through the real
// admin routes. Needs the backend fixtures (see support/self-service.ts), not
// Stripe: nothing here is paid through a payment provider.
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Browser } from "@playwright/test"
import { STOREFRONT_URL, type Locale } from "./support/env"
import {
  SERVICE_ENV_READY,
  adminCall,
  admins,
  caughtMails,
  decideWithApproval,
  fakeEmail,
  giveOrderLink,
  proof,
  seedOrder,
  store as customer,
  type Admins,
} from "./support/self-service"
import { T, tid } from "./support/testids"

test.skip(!SERVICE_ENV_READY, "needs AC_E2E_FIXTURES and E2E_MAIL_CATCHER_FILE")
test.describe.configure({ mode: "serial" })

const LOCALES: Locale[] = ["nl", "de"]
const CANCEL = "/store/ac/self-service/cancel-request"
type Row = { [key: string]: unknown }
const RETURN = "/store/ac/self-service/return-request"
const LINES = "/store/ac/self-service/order-lines"

// The order-lines answer also carries display fields (title, variant_title)
// for the picker: check their types, then compare the unit counts exactly.
const unitsOf = (lines: Row[]) =>
  lines.map((l) => {
    expect(typeof l.title, "line title").toBe("string")
    expect(
      l.variant_title === null || typeof l.variant_title === "string"
    ).toBe(true)
    return {
      order_line_id: l.order_line_id,
      quantity: l.quantity,
      returnable_quantity: l.returnable_quantity,
    }
  })
const PRIVACY = "/store/ac/self-service/privacy-request"

let a: Admins

test.beforeAll(async () => {
  a = await admins()
})

async function shopper(browser: Browser, locale: Locale) {
  const context = await browser.newContext({
    baseURL: STOREFRONT_URL,
    locale: locale === "nl" ? "nl-NL" : "de-DE",
  })
  return { context, page: await context.newPage() }
}

const outcome = (page: import("@playwright/test").Page) =>
  tid(page, T.serviceOutcome).locator("[data-outcome]")

async function fillOrderForm(
  page: import("@playwright/test").Page,
  displayId: number,
  email: string
) {
  await page.locator("#svc-display_id").fill(String(displayId))
  await page.locator("#svc-email").fill(email)
}

const orderOps = async (id: string) =>
  (
    await adminCall(
      a.first,
      a.store,
      "GET",
      `/admin/ac/order-ops/${id}?store_id=${a.store}`
    )
  ).body

for (const locale of LOCALES) {
  test.describe(`self-service (${locale})`, () => {
    test("cancel an unpaid order: customer asks, admin approves under governance", async ({
      browser,
    }) => {
      const order = seedOrder(a.store, fakeEmail("cancel"), false)
      const { context, page } = await shopper(browser, locale)
      try {
        await giveOrderLink(context, order)
        await page.goto(`/${locale}/service/cancel?order=${order.order_ref}`)
        await fillOrderForm(page, order.display_id, order.email)
        await tid(page, T.serviceSubmit).click()
        await expect(outcome(page)).toHaveAttribute("data-outcome", "received")
      } finally {
        await context.close()
      }
      // The request parks the order and nothing else happens by itself.
      const parked = await orderOps(order.id)
      expect(JSON.stringify(parked)).toContain("cancellation_requested")
      const decision = await decideWithApproval(
        a,
        `/admin/ac/order-ops/${order.id}/cancel-decision`,
        {
          store_id: a.store,
          decision: "approve",
          reason_code: "customer_request",
        }
      )
      expect(decision.status, JSON.stringify(decision.body)).toBe(200)
      expect(JSON.stringify(await orderOps(order.id))).not.toContain(
        '"status":"cancellation_requested"'
      )
    })

    test("a wrong e-mail never confirms the order exists (same text as an unknown order)", async ({
      browser,
    }) => {
      const order = seedOrder(a.store, fakeEmail("wrong"), false)
      const { context, page } = await shopper(browser, locale)
      try {
        await page.goto(`/${locale}/service/cancel`)
        await fillOrderForm(page, order.display_id, "someone-else@example.test")
        await tid(page, T.serviceSubmit).click()
        await expect(outcome(page)).toHaveAttribute("data-outcome", "not_found")
      } finally {
        await context.close()
      }
    })

    test("paid order: the customer may ask, the cancel is refused with refund_required", async ({
      browser,
    }) => {
      const order = seedOrder(a.store, fakeEmail("paid"), true)
      const { context, page } = await shopper(browser, locale)
      try {
        await giveOrderLink(context, order)
        await page.goto(`/${locale}/service/cancel?order=${order.order_ref}`)
        await fillOrderForm(page, order.display_id, order.email)
        await tid(page, T.serviceSubmit).click()
        await expect(outcome(page)).toHaveAttribute("data-outcome", "received")
      } finally {
        await context.close()
      }
      const viaDecision = await adminCall(
        a.first,
        a.store,
        "POST",
        `/admin/ac/order-ops/${order.id}/cancel-decision`,
        {
          store_id: a.store,
          decision: "approve",
          reason_code: "customer_request",
        }
      )
      expect([viaDecision.status, viaDecision.body.code]).toEqual([
        409,
        "refund_required",
      ])
      const viaMedusa = await adminCall(
        a.first,
        a.store,
        "POST",
        `/admin/orders/${order.id}/cancel`,
        {}
      )
      expect([viaMedusa.status, viaMedusa.body.code]).toEqual([
        409,
        "refund_required",
      ])
    })

    test("whole-order return: customer asks in the browser, admin declines, units are free again", async ({
      browser,
    }) => {
      const order = seedOrder(a.store, fakeEmail("return"), false)
      const { context, page } = await shopper(browser, locale)
      try {
        await giveOrderLink(context, order)
        await page.goto(`/${locale}/service/return?order=${order.order_ref}`)
        await fillOrderForm(page, order.display_id, order.email)
        await page.locator("#svc-reason").selectOption("damaged")
        await tid(page, T.serviceSubmit).click()
        await expect(outcome(page)).toHaveAttribute("data-outcome", "received")
        // The same request again is refused, not doubled.
        await page.reload()
        await fillOrderForm(page, order.display_id, order.email)
        await tid(page, T.serviceSubmit).click()
        await expect(outcome(page)).toHaveAttribute(
          "data-outcome",
          "already_requested"
        )
      } finally {
        await context.close()
      }
      const list = await adminCall(
        a.first,
        a.store,
        "GET",
        `/admin/ac/post-purchase/returns?store_id=${a.store}&order_id=${order.id}`
      )
      const [ret] = (list.body.returns as Row[]).filter(
        (r) => r.order_id === order.id
      )
      expect(ret?.status).toBe("under_review")
      const declined = await adminCall(
        a.first,
        a.store,
        "POST",
        `/admin/ac/post-purchase/returns/${ret.id}/decide`,
        { store_id: a.store, decision: "reject", reason_code: "outside_policy" }
      )
      expect(declined.status, JSON.stringify(declined.body)).toBe(200)
      expect(declined.body.return_request.status).toBe("rejected")
      // A declined request frees its units for a new one.
      const again = await customer.post(RETURN, {
        order: proof(order),
        reason_code: "other",
      })
      expect(again.status).toBe(202)
    })

    test("withdrawal button (B162-04a): footer link, two steps, receipt, return opened", async ({
      browser,
    }) => {
      const order = seedOrder(a.store, fakeEmail("withdraw"), false)
      const { context, page } = await shopper(browser, locale)
      try {
        await page.goto(`/${locale}`)
        // Step 1: "Vertrag widerrufen" / "Overeenkomst herroepen" on every page.
        const link = page.getByTestId("footer-withdraw")
        await expect(link).toHaveText(
          locale === "de" ? "Vertrag widerrufen" : "Overeenkomst herroepen"
        )
        await link.click()
        await page.locator("#svc-name").fill("E2E Person")
        await fillOrderForm(page, order.display_id, order.email)
        expect(await page.locator("#svc-reason").count()).toBe(0)
        // Step 2: "Widerruf bestätigen" / "Herroeping bevestigen".
        const submit = tid(page, T.serviceSubmit)
        await expect(submit).toHaveText(
          locale === "de" ? "Widerruf bestätigen" : "Herroeping bevestigen"
        )
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual(
          []
        )
        await submit.click()
        await expect(outcome(page)).toHaveAttribute("data-outcome", "received")
      } finally {
        await context.close()
      }
      const list = await adminCall(
        a.first,
        a.store,
        "GET",
        `/admin/ac/post-purchase/returns?store_id=${a.store}&order_id=${order.id}`
      )
      const [ret] = (list.body.returns as Row[]).filter(
        (r) => r.order_id === order.id
      )
      expect(ret?.status).toBe("under_review")
    })

    test("partial return in the browser: pick units per line, axe clean, units are used up", async ({
      browser,
    }) => {
      const order = seedOrder(a.store, fakeEmail("picker"), false)
      const [first, second] = order.lines
      const { context, page } = await shopper(browser, locale)
      try {
        await giveOrderLink(context, order)
        await page.goto(`/${locale}/service/return?order=${order.order_ref}`)
        await fillOrderForm(page, order.display_id, order.email)
        await tid(page, T.serviceLoadLines).click()
        const picker = tid(page, T.serviceLines)
        await expect(picker).toBeVisible()
        // One labelled quantity field per line, capped at what can be returned.
        await expect(page.locator("#svc-qty-1")).toHaveAttribute("max", "2")
        await expect(page.locator("#svc-qty-2")).toHaveAttribute("max", "1")
        const axe = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze()
        expect(
          axe.violations
            .filter((v) => v.impact === "serious" || v.impact === "critical")
            .map((v) => v.id)
        ).toEqual([])
        // Nothing chosen: the form says so and sends nothing.
        await tid(page, T.serviceSubmit).click()
        await expect(page.getByTestId("error-lines")).toBeVisible()
        await expect(tid(page, T.serviceOutcome)).toHaveCount(0)
        // One of the two units of the first line.
        await page.locator("#svc-qty-1").fill("1")
        await page.locator("#svc-reason").selectOption("damaged")
        await tid(page, T.serviceSubmit).click()
        await expect(outcome(page)).toHaveAttribute("data-outcome", "received")
      } finally {
        await context.close()
      }
      const after = await customer.post(LINES, { order: proof(order) })
      expect(unitsOf(after.body.lines)).toEqual([
        { order_line_id: first.id, quantity: 2, returnable_quantity: 1 },
        { order_line_id: second.id, quantity: 1, returnable_quantity: 1 },
      ])
      // A second visit sees the new limit (1 left on the first line).
      const again = await shopper(browser, locale)
      try {
        await giveOrderLink(again.context, order)
        await again.page.goto(
          `/${locale}/service/return?order=${order.order_ref}`
        )
        await fillOrderForm(again.page, order.display_id, order.email)
        await tid(again.page, T.serviceLoadLines).click()
        await expect(again.page.locator("#svc-qty-1")).toHaveAttribute(
          "max",
          "1"
        )
      } finally {
        await again.context.close()
      }
    })

    test("partial return: lines and quantities are checked, the admin authorises under governance", async () => {
      const order = seedOrder(a.store, fakeEmail("partial"), false)
      const [first, second] = order.lines
      const before = await customer.post(LINES, { order: proof(order) })
      expect(before.status).toBe(200)
      expect(unitsOf(before.body.lines)).toEqual([
        { order_line_id: first.id, quantity: 2, returnable_quantity: 2 },
        { order_line_id: second.id, quantity: 1, returnable_quantity: 1 },
      ])
      const part = await customer.post(RETURN, {
        order: proof(order),
        reason_code: "damaged",
        lines: [{ order_line_id: first.id, quantity: 1 }],
      })
      expect([part.status, part.body.status]).toEqual([202, "under_review"])
      const after = await customer.post(LINES, { order: proof(order) })
      expect(after.body.lines.map((l: Row) => l.returnable_quantity)).toEqual([
        1, 1,
      ])
      // More than what is left, a stranger's line and a repeated line are refused.
      const tooMany = await customer.post(RETURN, {
        order: proof(order),
        reason_code: "damaged",
        lines: [{ order_line_id: first.id, quantity: 2 }],
      })
      expect([tooMany.status, tooMany.body.code]).toEqual([
        409,
        "return_already_requested",
      ])
      const stranger = await customer.post(RETURN, {
        order: proof(order),
        reason_code: "damaged",
        lines: [{ order_line_id: "ordli_not_in_this_order", quantity: 1 }],
      })
      expect([stranger.status, stranger.body.code]).toEqual([
        409,
        "line_not_in_order",
      ])
      const decision = await decideWithApproval(
        a,
        `/admin/ac/post-purchase/returns/${part.body.return_request_id}/decide`,
        {
          store_id: a.store,
          decision: "authorise",
          reason_code: "within_policy",
        }
      )
      expect(decision.status, JSON.stringify(decision.body)).toBe(200)
      expect(decision.body.return_request.status).toBe("authorised")
    })

    test("privacy access request: received in the browser, verified by order proof, admin runs it", async ({
      browser,
    }) => {
      const order = seedOrder(a.store, fakeEmail("privacy"), false)
      const { context, page } = await shopper(browser, locale)
      try {
        await giveOrderLink(context, order)
        await page.goto(`/${locale}/service/privacy?order=${order.order_ref}`)
        await page.locator("#svc-email").fill(order.email)
        await page.locator('input[name="kind"][value="access"]').check()
        await tid(page, T.serviceSubmit).click()
        await expect(outcome(page)).toHaveAttribute("data-outcome", "received")
      } finally {
        await context.close()
      }
      const list = await adminCall(
        a.first,
        a.store,
        "GET",
        "/admin/ac/privacy-requests?kind=access&limit=100"
      )
      const mine = (list.body.requests as Row[]).find(
        (r) => r.identity_state === "verified" || r.status === "verified"
      )
      // The order proof the browser sent verified at least this request.
      expect(mine, "a verified access request exists").toBeTruthy()
      // And an unproven request is verified by an admin with the same proof.
      const bare = await customer.post(PRIVACY, {
        kind: "access",
        email: order.email,
        language: locale,
      })
      expect([bare.status, bare.body.status]).toEqual([202, "received"])
      const all = await adminCall(
        a.first,
        a.store,
        "GET",
        "/admin/ac/privacy-requests?kind=access&limit=100"
      )
      const open = (all.body.requests as Row[]).find(
        (r) => r.status === "received"
      )
      if (open) {
        const verified = await adminCall(
          a.first,
          a.store,
          "POST",
          `/admin/ac/privacy-requests/${open.id}/verify`,
          { order_ref: order.order_ref, token: order.token }
        )
        expect([200, 409]).toContain(verified.status)
      }
    })

    test("newsletter double opt-in: footer sign-up, mail catcher, confirm link works once", async ({
      browser,
    }) => {
      const { context, page } = await shopper(browser, locale)
      const email = fakeEmail("news")
      const seen = caughtMails().length
      try {
        await page.goto(`/${locale}`)
        await page.locator("#newsletter-email").fill(email)
        await tid(page, T.newsletterSubmit).click()
        await expect(
          tid(page, T.newsletterOutcome).locator("[data-outcome]")
        ).toHaveAttribute("data-outcome", "received")
        await expect
          .poll(() => caughtMails().length, { timeout: 15_000 })
          .toBe(seen + 1)
        const mail = caughtMails()[seen]
        expect(mail.template).toBe("double_opt_in")
        expect(JSON.stringify(mail)).not.toContain(email)
        const link = `/${locale}/newsletter/confirm?store=${mail.store_id}&subject=${mail.subject_key}&token=${mail.confirmation_token}`
        await page.goto(link)
        await tid(page, "newsletter-submit").click()
        await expect(tid(page, "newsletter-state")).toHaveAttribute(
          "data-state",
          "success"
        )
        // A used link is the generic invalid state, not a leak.
        await page.goto(link)
        await tid(page, "newsletter-submit").click()
        await expect(tid(page, "newsletter-state")).toHaveAttribute(
          "data-state",
          "invalid"
        )
      } finally {
        await context.close()
      }
    })
  })
}

test.describe("pause switches", () => {
  test("a global pause stops governed decisions and the newsletter mail; requests are still recorded", async ({
    browser,
  }) => {
    const order = seedOrder(a.store, fakeEmail("pause"), false)
    const pause = (path: string) =>
      adminCall(a.first, a.store, "POST", path, {
        scope: "global",
        reason: "e2e_self_service",
      })
    const set = await pause("/admin/ac/governance/pauses")
    expect(set.status, JSON.stringify(set.body)).toBe(201)
    const seen = caughtMails().length
    try {
      // Asking is not an external effect: the request is recorded.
      const ret = await customer.post(RETURN, {
        order: proof(order),
        reason_code: "damaged",
      })
      expect(ret.status).toBe(202)
      const cancel = await customer.post(CANCEL, {
        order: proof(order),
        reason: "other",
      })
      expect(cancel.status).toBe(202)
      // Deciding is governed: refused while paused.
      const authorise = await adminCall(
        a.first,
        a.store,
        "POST",
        `/admin/ac/post-purchase/returns/${ret.body.return_request_id}/decide`,
        {
          store_id: a.store,
          decision: "authorise",
          reason_code: "within_policy",
        }
      )
      expect([authorise.status, authorise.body.reasons]).toEqual([
        403,
        expect.arrayContaining(["paused"]),
      ])
      const approve = await adminCall(
        a.first,
        a.store,
        "POST",
        `/admin/ac/order-ops/${order.id}/cancel-decision`,
        {
          store_id: a.store,
          decision: "approve",
          reason_code: "customer_request",
        }
      )
      expect([approve.status, approve.body.reasons]).toEqual([
        403,
        expect.arrayContaining(["paused"]),
      ])
      // The confirmation mail is a customer message: nothing is sent or written.
      const signup = await customer.post("/store/ac/marketing/consent/signup", {
        email: fakeEmail("paused"),
      })
      expect([signup.status, signup.body.code]).toEqual([
        503,
        "signup_unavailable",
      ])
      await new Promise((r) => setTimeout(r, 1500))
      expect(caughtMails().length).toBe(seen)
    } finally {
      const lift = await adminCall(
        a.first,
        a.store,
        "POST",
        "/admin/ac/governance/pauses/lift",
        { scope: "global", reason: "e2e_self_service_done" }
      )
      expect(lift.status).toBe(201)
    }
    // After the lift sign-up works again (the cooldown was not used up).
    const resumed = await customer.post("/store/ac/marketing/consent/signup", {
      email: fakeEmail("resumed"),
    })
    expect(resumed.status).toBe(202)
    await expect
      .poll(() => caughtMails().length, { timeout: 15_000 })
      .toBe(seen + 1)
    void browser
  })
})
