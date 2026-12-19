import type { Dictionary } from "@/i18n/types"
import {
  contactHref,
  type SafetyParty,
  type SafetyView,
} from "@/lib/product-safety"

/** GPSR Art. 19 product safety block on the product page (B162-04b). */
export function ProductSafety({
  safety,
  skus,
  text,
}: {
  safety: SafetyView
  skus: string[]
  text: Dictionary["product"]
}) {
  const party = (label: string, p: SafetyParty, testId: string) => {
    const href = contactHref(p.contact)
    return (
      <div data-testid={testId}>
        <dt>{label}</dt>
        <dd>
          {p.name}
          <br />
          {p.address}
          <br />
          {href ? <a href={href}>{p.contact}</a> : p.contact}
        </dd>
      </div>
    )
  }
  return (
    <section aria-labelledby="product-safety" data-testid="product-safety">
      <h2 id="product-safety">{text.safetyHeading}</h2>
      <dl>
        {party(
          text.safetyManufacturer,
          safety.manufacturer,
          "safety-manufacturer"
        )}
        {safety.responsiblePerson
          ? party(
              text.safetyResponsible,
              safety.responsiblePerson,
              "safety-responsible"
            )
          : null}
        <div>
          <dt>{text.safetyIdentifiers}</dt>
          <dd>{[...new Set(skus)].join(", ")}</dd>
        </div>
        {safety.warnings ? (
          <div data-testid="safety-warnings">
            <dt>{text.safetyWarnings}</dt>
            <dd>{safety.warnings}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  )
}
