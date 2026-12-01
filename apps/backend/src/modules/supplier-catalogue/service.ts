import { MedusaError, MedusaService } from "@medusajs/framework/utils"
import type { SupplierId } from "../../lib/supplier/contract"
import SupplierMatchCandidate from "./models/supplier-match-candidate"
import SupplierProductLink from "./models/supplier-product-link"
import SupplierVariantLink from "./models/supplier-variant-link"
import {
  MATCH_DECISIONS,
  proposeMatches,
  type MatchDecision,
  type VariantIdentity,
} from "./identity"

function isUniqueViolation(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? "")
  const code = (e as { code?: string })?.code
  return code === "23505" || /already exists|duplicate key|unique/i.test(msg)
}

/**
 * Identity, provenance and match candidates of supplier products
 * (supplier-pipeline.md section 7.1). Writes only its own tables; the
 * catalogue itself is written by the catalogue import (mapping layer).
 */

export type VariantLinkRef = {
  external_variant_id: string
  variant_id: string | null
  product_id: string | null
}

export type LinkWrite = {
  supplier_id: SupplierId
  external_product_id: string
  product_id: string | null
  variants: {
    external_variant_id: string
    variant_id: string | null
    sku: string | null
    gtin: string | null
    gtin14: string | null
    brand_mpn: string | null
  }[]
  /** Only set when the catalogue now holds this record's values. */
  content?: {
    content_hash: string
    provenance: Record<string, unknown>
    data: Record<string, unknown>
    catalogue_import_run_id: string
  }
  last_run_id: string
  last_result: string
  seen_at: Date
  source_updated_at: Date | null
  quarantine: unknown | null
}

const BATCH = 500
const chunks = <T>(list: T[], n = BATCH) =>
  Array.from({ length: Math.ceil(list.length / n) }, (_, i) =>
    list.slice(i * n, i * n + n)
  )

class SupplierCatalogueModuleService extends MedusaService({
  SupplierProductLink,
  SupplierVariantLink,
  SupplierMatchCandidate,
}) {
  /** Stock/cost lookup for AG-004-05: only variants with a Medusa variant are returned. */
  async findVariantLinks(
    supplierId: SupplierId,
    externalVariantIds: string[]
  ): Promise<VariantLinkRef[]> {
    const out: VariantLinkRef[] = []
    for (const ids of chunks([...new Set(externalVariantIds)])) {
      const rows = await this.listSupplierVariantLinks(
        { supplier_id: supplierId, external_variant_id: ids },
        { take: null }
      )
      for (const r of rows)
        if (r.variant_id)
          out.push({
            external_variant_id: r.external_variant_id,
            variant_id: r.variant_id,
            product_id: r.product_id,
          })
    }
    return out
  }

  /** Every variant link of a supplier (full stock reconciliation, AG-004-05). */
  async listVariantLinksForSupplier(supplierId: SupplierId) {
    return this.listSupplierVariantLinks(
      { supplier_id: supplierId },
      { take: null }
    )
  }

  async findProductLinks(supplierId: SupplierId, externalProductIds: string[]) {
    const out = new Map<string, any>()
    for (const ids of chunks([...new Set(externalProductIds)])) {
      const rows = await this.listSupplierProductLinks(
        { supplier_id: supplierId, external_product_id: ids },
        { take: null }
      )
      for (const r of rows) out.set(r.external_product_id, r)
    }
    return out
  }

  /** Variant ID → owning external product, for "variant moved" checks. */
  async findVariantOwners(
    supplierId: SupplierId,
    externalVariantIds: string[]
  ) {
    const out = new Map<string, string>()
    for (const ids of chunks([...new Set(externalVariantIds)])) {
      const rows = await this.listSupplierVariantLinks(
        { supplier_id: supplierId, external_variant_id: ids },
        { take: null }
      )
      for (const r of rows)
        out.set(r.external_variant_id, r.external_product_id)
    }
    return out
  }

  /** Creates or updates link rows and their variant rows; returns link IDs by external ID. */
  async saveLinks(writes: LinkWrite[]): Promise<{
    ids: Map<string, string>
    created: number
    updated: number
  }> {
    const ids = new Map<string, string>()
    let created = 0
    let updated = 0
    const bySupplier = new Map<string, LinkWrite[]>()
    for (const w of writes)
      bySupplier.set(w.supplier_id, [
        ...(bySupplier.get(w.supplier_id) ?? []),
        w,
      ])
    for (const [supplierId, list] of bySupplier) {
      const existing = await this.findProductLinks(
        supplierId,
        list.map((w) => w.external_product_id)
      )
      for (const w of list) {
        const have = existing.get(w.external_product_id)
        const base = {
          supplier_id: w.supplier_id,
          external_product_id: w.external_product_id,
          product_id: w.product_id ?? have?.product_id ?? null,
          variants: w.variants.map((v) => ({
            external_variant_id: v.external_variant_id,
            variant_id: v.variant_id,
            sku: v.sku,
            gtin: v.gtin,
          })),
          last_run_id: w.last_run_id,
          last_result: w.last_result,
          last_seen_at: w.seen_at,
          source_updated_at: w.source_updated_at,
          quarantine: w.quarantine as any,
          ...(w.content
            ? {
                content_hash: w.content.content_hash,
                provenance: w.content.provenance,
                data: w.content.data,
                last_catalogue_import_run_id: w.content.catalogue_import_run_id,
              }
            : {}),
        }
        let id: string
        if (have) {
          // Without applied content, keep the stored variants/identity: they
          // describe what the catalogue holds, not an unapplied record.
          const patch: Record<string, unknown> = w.content
            ? base
            : {
                product_id: base.product_id,
                last_run_id: base.last_run_id,
                last_result: base.last_result,
                last_seen_at: base.last_seen_at,
                quarantine: base.quarantine,
              }
          await this.updateSupplierProductLinks({ id: have.id, ...patch })
          id = have.id
          updated++
        } else {
          const row = await this.createSupplierProductLinks({
            content_hash: null,
            provenance: {},
            data: {},
            last_catalogue_import_run_id: null,
            ...base,
          } as any)
          id = row.id
          created++
        }
        ids.set(w.external_product_id, id)
        if (have && !w.content) continue
        const rows = await this.findVariantRows(
          supplierId,
          w.variants.map((v) => v.external_variant_id)
        )
        const creates: any[] = []
        for (const v of w.variants) {
          const row = {
            supplier_id: supplierId,
            external_variant_id: v.external_variant_id,
            link_id: id,
            external_product_id: w.external_product_id,
            product_id: base.product_id,
            variant_id: v.variant_id,
            sku: v.sku,
            gtin14: v.gtin14,
            brand_mpn: v.brand_mpn,
          }
          const old = rows.get(v.external_variant_id)
          if (old) await this.updateSupplierVariantLinks({ id: old.id, ...row })
          else creates.push(row)
        }
        if (creates.length) await this.createSupplierVariantLinks(creates)
      }
    }
    return { ids, created, updated }
  }

  private async findVariantRows(supplierId: string, evids: string[]) {
    const out = new Map<string, any>()
    for (const ids of chunks(evids)) {
      const rows = await this.listSupplierVariantLinks(
        { supplier_id: supplierId, external_variant_id: ids },
        { take: null }
      )
      for (const r of rows) out.set(r.external_variant_id, r)
    }
    return out
  }

  /**
   * Proposes match candidates for the given links against other suppliers'
   * variants with the same GTIN or brand + MPN. Existing pairs are kept as
   * they are (an operator decision is never reset). Returns the number created.
   */
  async proposeMatchCandidates(linkIds: string[]): Promise<number> {
    if (!linkIds.length) return 0
    const mine: VariantIdentity[] = []
    for (const ids of chunks([...new Set(linkIds)]))
      mine.push(
        ...((await this.listSupplierVariantLinks(
          { link_id: ids },
          { take: null }
        )) as any)
      )
    const gtins = [
      ...new Set(mine.map((v) => v.gtin14).filter(Boolean)),
    ] as string[]
    const keys = [
      ...new Set(mine.map((v) => v.brand_mpn).filter(Boolean)),
    ] as string[]
    const others: VariantIdentity[] = []
    for (const g of chunks(gtins))
      others.push(
        ...((await this.listSupplierVariantLinks(
          { gtin14: g },
          { take: null }
        )) as any)
      )
    for (const k of chunks(keys))
      others.push(
        ...((await this.listSupplierVariantLinks(
          { brand_mpn: k },
          { take: null }
        )) as any)
      )
    const proposed = proposeMatches(mine, others)
    if (!proposed.length) return 0
    const existing = await this.listSupplierMatchCandidates(
      { link_a_id: [...new Set(proposed.map((p) => p.link_a_id))] },
      { take: null }
    )
    const have = new Set(
      existing.map(
        (e) => `${e.kind}|${e.link_a_id}|${e.link_b_id}|${e.match_key}`
      )
    )
    const fresh = proposed.filter(
      (p) => !have.has(`${p.kind}|${p.link_a_id}|${p.link_b_id}|${p.match_key}`)
    )
    if (!fresh.length) return 0
    const rows = fresh.map((p) => ({ ...p, status: "proposed" as const }))
    try {
      await this.createSupplierMatchCandidates(rows)
      return rows.length
    } catch (e) {
      if (!isUniqueViolation(e)) throw e
    }
    // Another supplier's run proposed some of these pairs at the same time
    // (AG8-36): a unique violation means "already proposed", never a failure.
    let created = 0
    for (const row of rows) {
      try {
        await this.createSupplierMatchCandidates([row])
        created++
      } catch (e) {
        if (!isUniqueViolation(e)) throw e
      }
    }
    return created
  }

  /** Records an operator decision only; nothing is merged (section 7.1 rule 5). */
  async decideMatchCandidate(
    id: string,
    decision: MatchDecision,
    actor: string | { actor_id: string; note?: string }
  ) {
    // Who decided is required for the audit trail (AG8-35). A plain string is
    // accepted as the actor ID too, so no caller can store a null decider.
    const by = typeof actor === "string" ? { actor_id: actor } : (actor ?? {})
    const actorId = typeof by.actor_id === "string" ? by.actor_id.trim() : ""
    if (!actorId)
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "actor required")
    if (!(MATCH_DECISIONS as readonly string[]).includes(decision))
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "invalid decision")
    await this.retrieveSupplierMatchCandidate(id)
    return this.updateSupplierMatchCandidates({
      id,
      status: decision,
      decided_at: new Date(),
      decided_by: actorId,
      note: "note" in by && by.note ? String(by.note).slice(0, 500) : null,
    })
  }

  /** Provenance view of one linked product (admin, AG-004-06). */
  async getLinkProvenance(linkId: string) {
    const link = await this.retrieveSupplierProductLink(linkId)
    return {
      id: link.id,
      supplier_id: link.supplier_id,
      external_product_id: link.external_product_id,
      product_id: link.product_id,
      variants: link.variants,
      provenance: link.provenance,
      data: link.data,
      last_run_id: link.last_run_id,
      last_catalogue_import_run_id: link.last_catalogue_import_run_id,
      last_result: link.last_result,
      last_seen_at: link.last_seen_at,
      source_updated_at: link.source_updated_at,
      quarantine: link.quarantine,
    }
  }
}

export default SupplierCatalogueModuleService
