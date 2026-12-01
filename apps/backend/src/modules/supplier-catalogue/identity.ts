import type { SupplierId } from "../../lib/supplier/contract"

/**
 * Pure identity rules of supplier-pipeline.md section 7.1. Rule 1: a link is
 * keyed by supplier and external product ID only. Rule 5: across suppliers,
 * the same valid GTIN or the same brand + MPN only *proposes* a match.
 * Titles are never compared.
 */

export const linkKey = (supplierId: SupplierId, externalProductId: string) =>
  `${supplierId}\u0000${externalProductId}`

const fold = (s: string) =>
  s
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "")

/** Folded `brand|mpn` (case, accents, spaces and punctuation ignored), or null. */
export function brandMpnKey(brand?: string, mpn?: string): string | null {
  if (!brand || !mpn) return null
  const b = fold(brand)
  const m = fold(mpn)
  return b.length >= 2 && m.length >= 3 ? `${b}|${m}` : null
}

export type VariantIdentity = {
  supplier_id: SupplierId
  link_id: string
  gtin14: string | null
  brand_mpn: string | null
}

export type ProposedMatch = {
  kind: "same_gtin" | "same_brand_mpn"
  link_a_id: string
  link_b_id: string
  supplier_a_id: SupplierId
  supplier_b_id: SupplierId
  match_key: string
}

/**
 * Pairs of product links from *different* suppliers sharing a GTIN or a
 * brand + MPN key. Same-supplier pairs are not candidates (they are separate
 * supplier records or variants). Deterministic and duplicate-free.
 */
export function proposeMatches(
  mine: VariantIdentity[],
  others: VariantIdentity[]
): ProposedMatch[] {
  const out = new Map<string, ProposedMatch>()
  for (const a of mine) {
    for (const b of others) {
      if (a.supplier_id === b.supplier_id || a.link_id === b.link_id) continue
      const kinds: [ProposedMatch["kind"], string | null][] = [
        ["same_gtin", a.gtin14 && a.gtin14 === b.gtin14 ? a.gtin14 : null],
        [
          "same_brand_mpn",
          a.brand_mpn && a.brand_mpn === b.brand_mpn ? a.brand_mpn : null,
        ],
      ]
      for (const [kind, key] of kinds) {
        if (!key) continue
        const [x, y] = a.link_id < b.link_id ? [a, b] : [b, a]
        const m: ProposedMatch = {
          kind,
          link_a_id: x.link_id,
          link_b_id: y.link_id,
          supplier_a_id: x.supplier_id,
          supplier_b_id: y.supplier_id,
          match_key: key,
        }
        out.set(`${kind}|${m.link_a_id}|${m.link_b_id}|${key}`, m)
      }
    }
  }
  return [...out.values()].sort((p, q) =>
    `${p.kind}${p.link_a_id}${p.link_b_id}${p.match_key}` <
    `${q.kind}${q.link_a_id}${q.link_b_id}${q.match_key}`
      ? -1
      : 1
  )
}

export const MATCH_DECISIONS = [
  "confirmed_same",
  "different",
  "ignored",
] as const
export type MatchDecision = (typeof MATCH_DECISIONS)[number]
