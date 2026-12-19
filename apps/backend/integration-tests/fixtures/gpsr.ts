// Valid GPSR safety information for feed fixtures (B168-11). The gate stays on
// in every test; fixtures carry the data instead of opting out.
export const GPSR_SAFETY = {
  manufacturer: {
    name: "Example Maker BV",
    address: "1 Teststraat, 3511 AA Utrecht",
    contact: "safety@maker.example.test",
    country: "NL",
  },
  warnings: {
    "de-DE": "Nicht für Kinder unter 3 Jahren.",
    "nl-NL": "Niet voor kinderen onder 3 jaar.",
  },
}

/** Adds the safety block to every product of a parsed feed; returns the feed. */
export function withGpsr<T extends { products: any[] }>(feed: T): T {
  for (const p of feed.products) p.safety = structuredClone(GPSR_SAFETY)
  return feed
}
