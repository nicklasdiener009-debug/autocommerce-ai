import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { Modules } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv } from "../helpers"
import { runRetention } from "../../src/jobs/data-retention"
import {
  ANONYMISED_ADDRESS,
  ANONYMISED_ORDER_EMAIL,
} from "../../src/lib/retention/order-email"

/**
 * B161-10 (decision G5): past the fiscal retention period the retention job
 * clears the name, street, city, postal code and phone of an order's
 * shipping and billing addresses together with its e-mail; country, totals
 * and currency stay. Never inside the period, nothing in dry mode, and a
 * second run changes nothing. Real Order module and database.
 */

applyTestEnv()
jest.setTimeout(240 * 1000)

const address = (tag: string) => ({
  first_name: `First-${tag}`,
  last_name: `Last-${tag}`,
  company: `Company ${tag}`,
  address_1: `Street ${tag} 1`,
  address_2: "Floor 2",
  city: "Utrecht",
  province: "UT",
  postal_code: "3511 AA",
  phone: "+31 30 000 0000",
  country_code: "nl",
  metadata: { note: `door code ${tag}` },
})

medusaIntegrationTestRunner({
  testSuite: ({ getContainer }) => {
    let container: MedusaContainer

    beforeAll(() => {
      container = getContainer()
    })

    it("G5: order addresses are anonymised with the e-mail, only after the fiscal period, idempotently", async () => {
      const orders = container.resolve(Modules.ORDER)
      const email = `g5-address-${Date.now()}@example.test`
      const [order] = await orders.createOrders([
        {
          email,
          currency_code: "eur",
          shipping_address: address("ship"),
          billing_address: address("bill"),
          items: [{ title: "Synthetic item", quantity: 1, unit_price: 1295 }],
        } as never,
      ])
      const read = async () =>
        (
          await orders.listOrders(
            { id: order.id },
            { relations: ["shipping_address", "billing_address", "items"] }
          )
        )[0] as any
      const year = new Date().getUTCFullYear()

      // Inside the period (default 10 years): untouched.
      const inside = await runRetention(
        container,
        new Date(Date.UTC(year + 5, 5, 1)),
        { DATA_RETENTION: "on" }
      )
      expect(inside!.order_emails_anonymised).toBe(0)
      let o = await read()
      expect(o.email).toBe(email)
      expect(o.shipping_address.first_name).toBe("First-ship")
      expect(o.billing_address.address_1).toBe("Street bill 1")

      // Dry run past the period: counts, writes nothing.
      const later = new Date(Date.UTC(year + 11, 5, 1))
      const dry = await runRetention(container, later, {
        DATA_RETENTION: "dry",
      })
      expect(dry!.order_emails_anonymised).toBeGreaterThan(0)
      o = await read()
      expect(o.email).toBe(email)
      expect(o.shipping_address.phone).toBe("+31 30 000 0000")

      // On: e-mail and both addresses anonymised, fiscal fields kept.
      const on = await runRetention(container, later, { DATA_RETENTION: "on" })
      expect(on!.order_emails_anonymised).toBeGreaterThan(0)
      o = await read()
      expect(o.email).toBe(ANONYMISED_ORDER_EMAIL)
      for (const a of [o.shipping_address, o.billing_address]) {
        for (const k of Object.keys(ANONYMISED_ADDRESS))
          expect([k, a[k] ?? null]).toEqual([k, null])
        expect(a.country_code).toBe("nl")
      }
      expect(o.currency_code).toBe("eur")
      expect(o.items).toHaveLength(1)
      expect(Number(o.items[0].unit_price)).toBe(1295)
      const anonymised = JSON.stringify(o)
      for (const pii of ["First-", "Last-", "Street", "3511", "+31", "door"])
        expect(anonymised).not.toContain(pii)

      // Idempotent: a second run finds nothing to do.
      const again = await runRetention(container, later, {
        DATA_RETENTION: "on",
      })
      expect(again!.order_emails_anonymised).toBe(0)
    })
  },
})
