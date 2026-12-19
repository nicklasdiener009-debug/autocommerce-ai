import { assertNoLiveStripeKeys } from "../../modules/stripe-checkout/guard"
import { policyFromEnv, retentionMode } from "../retention/policy"
import { sellerFromEnv } from "../invoicing/seller"

/**
 * Owner "launch readiness" checks (B139-04). Pure and read only: it looks at
 * the environment it is given and reports names and statuses, NEVER values.
 * Stripe-side facts (webhook event subscription) cannot be read from here, so
 * they are listed as `manual` for the owner to confirm in the dashboard.
 */
export type CheckStatus = "ok" | "warn" | "fail" | "manual"
export type Check = {
  id: string
  status: CheckStatus
  label: { nl: string; en: string }
  detail: { nl: string; en: string }
}
type Env = Record<string, string | undefined>

export const REQUIRED_STRIPE_EVENTS = [
  "checkout.session.completed",
  "payment_intent.payment_failed",
  "charge.refunded",
  "charge.refund.updated",
  "refund.failed",
  "charge.dispute.created",
] as const

const check = (
  id: string,
  status: CheckStatus,
  nl: [string, string],
  en: [string, string]
): Check => ({
  id,
  status,
  label: { nl: nl[0], en: en[0] },
  detail: { nl: nl[1], en: en[1] },
})

export function launchReadiness(env: Env = process.env): Check[] {
  const out: Check[] = []
  const linkOk = (env.ORDER_LINK_SECRET ?? "").length >= 32
  out.push(
    check(
      "order_link_secret",
      linkOk ? "ok" : "fail",
      [
        "Orderlink-geheim",
        linkOk
          ? "Ingesteld (minimaal 32 tekens)."
          : "Ontbreekt of te kort: geen statuslinks in mails.",
      ],
      [
        "Order link secret",
        linkOk
          ? "Set (at least 32 characters)."
          : "Missing or too short: no status links in emails.",
      ]
    )
  )
  const seller = sellerFromEnv(env as NodeJS.ProcessEnv)
  out.push(
    check(
      "legal_seller",
      seller.complete ? "ok" : "fail",
      [
        "Verkopergegevens (LEGAL_SELLER_*)",
        seller.complete
          ? "Compleet."
          : "Onvolledig: facturen tonen een tijdelijke tekst.",
      ],
      [
        "Seller details (LEGAL_SELLER_*)",
        seller.complete
          ? "Complete."
          : "Incomplete: invoices show a placeholder.",
      ]
    )
  )
  let live = false
  try {
    assertNoLiveStripeKeys(env)
  } catch {
    live = true
  }
  out.push(
    check(
      "stripe_test_mode",
      live ? "fail" : "ok",
      [
        "Betalingen",
        live
          ? "Een live Stripe-sleutel is aanwezig: niet toegestaan zonder besluit van de eigenaar."
          : "Alleen testsleutels; geen live betalingen.",
      ],
      [
        "Payments",
        live
          ? "A live Stripe key is present: not allowed without an owner decision."
          : "Test keys only; no live payments.",
      ]
    )
  )
  const hook = !!(env.STRIPE_WEBHOOK_SECRET ?? "").trim()
  out.push(
    check(
      "stripe_webhook_secret",
      hook ? "ok" : "fail",
      ["Stripe-webhookgeheim", hook ? "Ingesteld." : "Ontbreekt."],
      ["Stripe webhook secret", hook ? "Set." : "Missing."]
    )
  )
  out.push(
    check(
      "stripe_webhook_events",
      "manual",
      [
        "Stripe-webhookgebeurtenissen",
        `Controleer in het Stripe-dashboard: ${REQUIRED_STRIPE_EVENTS.join(", ")}.`,
      ],
      [
        "Stripe webhook events",
        `Confirm in the Stripe dashboard: ${REQUIRED_STRIPE_EVENTS.join(", ")}.`,
      ]
    )
  )
  const t = (env.MAIL_TRANSPORT || "noop").toLowerCase()
  const mailStatus: CheckStatus =
    t === "smtp" ? "ok" : t === "memory" ? "warn" : "fail"
  out.push(
    check(
      "mail_transport",
      mailStatus,
      [
        "Mailverzending",
        `Transport: ${t === "smtp" || t === "memory" ? t : "noop"}${mailStatus === "ok" ? "." : ": er worden geen echte mails verstuurd."}`,
      ],
      [
        "Mail transport",
        `Transport: ${t === "smtp" || t === "memory" ? t : "noop"}${mailStatus === "ok" ? "." : ": no real emails are sent."}`,
      ]
    )
  )
  const seo = ["on", "1", "true"].includes(
    (env.STOREFRONT_INDEXING ?? "").trim().toLowerCase()
  )
  out.push(
    check(
      "seo_switch",
      "ok",
      [
        "SEO-schakelaar (STOREFRONT_INDEXING)",
        seo
          ? "Aan: zoekmachinetags worden geplaatst."
          : "Uit (standaard, vóór de lancering).",
      ],
      [
        "SEO switch (STOREFRONT_INDEXING)",
        seo
          ? "On: search engine tags are rendered."
          : "Off (default, before launch).",
      ]
    )
  )
  const mode = retentionMode(env)
  const warned: string[] = []
  const policy = policyFromEnv(env, (v) => warned.push(v))
  out.push(
    check(
      "retention",
      mode === "on" ? "ok" : "warn",
      [
        "Bewaartermijnen",
        `Modus: ${mode}; contact ${policy.contact_email_days} d, support ${policy.support_inbound_days} d, privacy ${policy.privacy_details_days} d${warned.length ? `; genegeerde variabelen: ${warned.join(", ")}` : ""}.`,
      ],
      [
        "Data retention",
        `Mode: ${mode}; contact ${policy.contact_email_days} d, support ${policy.support_inbound_days} d, privacy ${policy.privacy_details_days} d${warned.length ? `; ignored variables: ${warned.join(", ")}` : ""}.`,
      ]
    )
  )
  return out
}

export const readinessSummary = (checks: Check[]) => ({
  fail: checks.filter((c) => c.status === "fail").length,
  warn: checks.filter((c) => c.status === "warn").length,
  manual: checks.filter((c) => c.status === "manual").length,
  ready: !checks.some((c) => c.status === "fail"),
})
