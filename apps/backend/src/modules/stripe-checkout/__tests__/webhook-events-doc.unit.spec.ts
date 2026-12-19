import { readFileSync } from "fs"
import { join } from "path"
import * as webhook from "../webhook"

/**
 * FINAL-04: every Stripe event type the backend handles must be on the
 * subscription page the owner follows and in the staging forwarder's
 * `stripe listen --events` list, or it is silently never delivered.
 */
const root = join(__dirname, "../../../../../..")
const handled = Object.entries(webhook)
  .filter(([k, v]) => k.endsWith("_EVENT_TYPES") && Array.isArray(v))
  .flatMap(([, v]) => v as unknown as string[])

describe("Stripe webhook subscription list (FINAL-04)", () => {
  it("finds the event type lists in the code", () => {
    expect(handled).toEqual(
      expect.arrayContaining([
        "checkout.session.completed",
        "charge.dispute.created",
      ])
    )
  })

  it("the subscription page lists every handled event type", () => {
    const doc = readFileSync(
      join(root, "docs/operations/stripe-webhook-events.md"),
      "utf8"
    )
    for (const t of handled) expect(doc).toContain(`\`${t}\``)
  })

  it("the staging forwarder forwards every handled event type", () => {
    const compose = readFileSync(
      join(root, "docker-compose.staging.yml"),
      "utf8"
    )
    const m = compose.match(/--events\s+([a-z0-9_.,]+)/)
    expect(m).not.toBeNull()
    const forwarded = m![1].split(",")
    for (const t of handled) expect(forwarded).toContain(t)
  })
})
