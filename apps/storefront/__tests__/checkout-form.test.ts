import { describe, expect, it } from "vitest"
import {
  isStripeCheckoutUrl,
  mapBackendError,
  normalisePostalCode,
  parseCheckoutForm,
  unavailableFormError,
} from "@/lib/checkout-form"
import { de } from "@/i18n/de"
import { nl } from "@/i18n/nl"

const form = (values: Record<string, string>) => new Map(Object.entries(values))
const valid = {
  email: " Test@Example.com ",
  first_name: "Test",
  last_name: "Klant",
  address_1: "Teststraat 1",
  address_2: "",
  postal_code: "1234ab",
  city: "Utrecht",
}

describe("parseCheckoutForm", () => {
  it("accepts a complete Dutch address and normalises it", () => {
    const { values, fieldErrors } = parseCheckoutForm(form(valid), "nl")
    expect(fieldErrors).toEqual({})
    expect(values.email).toBe("test@example.com")
    expect(values.postal_code).toBe("1234 AB")
  })

  it("reports required, email and postal code errors per field", () => {
    const { fieldErrors } = parseCheckoutForm(
      form({ ...valid, email: "nope", first_name: "", postal_code: "123" }),
      "nl"
    )
    expect(fieldErrors).toEqual({
      email: "invalid_email",
      first_name: "required",
      postal_code: "invalid_postal_code",
    })
  })

  it("uses the German postal code rule for the German market", () => {
    expect(
      parseCheckoutForm(form({ ...valid, postal_code: "10115" }), "de")
        .fieldErrors
    ).toEqual({})
    expect(parseCheckoutForm(form(valid), "de").fieldErrors).toEqual({
      postal_code: "invalid_postal_code",
    })
  })

  it("collects only the contract fields (no country, no extras)", () => {
    const { values } = parseCheckoutForm(
      form({ ...valid, country_code: "us", price: "1" }),
      "nl"
    )
    expect(Object.keys(values).sort()).toEqual(
      [
        "address_1",
        "address_2",
        "city",
        "email",
        "first_name",
        "last_name",
        "postal_code",
      ].sort()
    )
  })

  it("normalises postal codes", () => {
    expect(normalisePostalCode(" 1234 ab ", "nl")).toBe("1234 AB")
    expect(normalisePostalCode(" 10115 ", "de")).toBe("10115")
  })
})

describe("backend error codes", () => {
  it("maps every contract code to a localised message", () => {
    for (const code of [
      "invalid_cart",
      "cart_completed",
      "missing_field",
      "invalid_email",
      "invalid_address",
      "unsupported_country",
      "item_unavailable",
      "no_shipping_method",
      "payment_pending",
      "price_changed",
      "below_store_price",
      "rate_limited",
      "store_not_active",
      "store_misconfigured",
      "below_store_price",
      "product_not_available",
    ]) {
      const { formError } = mapBackendError(code)
      expect(formError).toBe(code)
      expect(nl.checkout.errors[formError]).toBeTruthy()
      expect(de.checkout.errors[formError]).toBeTruthy()
    }
    expect(mapBackendError("invalid_email").field).toBe("email")
  })

  it("falls back to a generic message for unknown codes", () => {
    expect(mapBackendError("stack_trace_here")).toEqual({
      formError: "generic",
    })
    expect(mapBackendError(null)).toEqual({ formError: "generic" })
  })

  it("an outage with payment_unavailable says payment is not possible (F-04)", () => {
    const key = unavailableFormError("payment_unavailable")
    expect(key).toBe("payment_unavailable")
    expect(nl.checkout.errors[key]).toBe(
      "Betalen is op dit moment niet mogelijk. Probeer het later opnieuw."
    )
    expect(de.checkout.errors[key]).toBe(
      "Bezahlen ist gerade nicht möglich. Bitte versuche es später erneut."
    )
    for (const other of ["unexpected", null, undefined]) {
      expect(unavailableFormError(other)).toBe("backend_unavailable")
    }
  })
})

describe("Stripe redirect", () => {
  it("follows only https://checkout.stripe.com URLs", () => {
    expect(
      isStripeCheckoutUrl("https://checkout.stripe.com/c/pay/cs_test_123")
    ).toBe(true)
    expect(
      isStripeCheckoutUrl("http://checkout.stripe.com/c/pay/cs_test_123")
    ).toBe(false)
    expect(
      isStripeCheckoutUrl("https://checkout.stripe.com.evil.example/x")
    ).toBe(false)
    expect(
      isStripeCheckoutUrl("https://evil.example/?u=checkout.stripe.com")
    ).toBe(false)
    expect(isStripeCheckoutUrl(undefined)).toBe(false)
  })
})
