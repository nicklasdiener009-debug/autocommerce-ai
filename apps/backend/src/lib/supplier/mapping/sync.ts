import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { runImport } from "../../../modules/catalogue-import/lib/run"
import type { ImportReport } from "../../../modules/catalogue-import/lib/report"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../modules/supplier-catalogue"
import { brandMpnKey } from "../../../modules/supplier-catalogue/identity"
import type SupplierCatalogueModuleService from "../../../modules/supplier-catalogue/service"
import type { LinkWrite } from "../../../modules/supplier-catalogue/service"
import { validateProductBatch, type CanonicalRules } from "../canonical"
import type {
  CanonicalProduct,
  CatalogueSync,
  QuarantineCode,
  QuarantinedRecord,
  SupplierId,
} from "../contract"
import { validateGtin } from "../normalise/gtin"
import {
  catalogueProvenance,
  contentHash,
  FEED_FORMAT,
  linkData,
  MappingError,
  toFeedProduct,
  type FeedProductOut,
  supplierSourceId,
} from "./to-feed"

/**
 * Catalogue domain of the supplier pipeline (supplier-pipeline.md 7.2):
 * canonical products → validation and identity → `autocommerce.catalogue.v1`
 * (supplier profile) → the existing `runImport` (parse, ownership, lock,
 * plan, confirmation, publish-last, report) → link rows, provenance and
 * match candidates. Never publishes, never writes a selling price or stock.
 */

/** Per-supplier settings from the registry (AG-004-03); safe defaults without one. */
export type SupplierCatalogueRules = {
  currencies?: string[]
  /** Catalogue category handles a `category_ref` may map to (registry `categories`). */
  categories?: string[]
  attribute_keys?: Record<string, string>
}

export type CatalogueSyncOptions = {
  rules?: (supplierId: SupplierId) => Promise<SupplierCatalogueRules | null>
  env?: NodeJS.ProcessEnv
  now?: () => Date
}

export type CatalogueSyncResult = Awaited<
  ReturnType<CatalogueSync["applyProducts"]>
> & {
  /** Every catalogue import run of this batch (one per chunk); the last is `catalogue_import_run_id`. */
  catalogue_import_run_ids: string[]
  /** Per product: what happened, by external product ID. */
  results: {
    external_product_id: string
    result: string
    product_id?: string
    link_id?: string
  }[]
}

/** Chunk limits below the catalogue file limits (1,000 products, 5,000 variants, 5 MB). */
export const CHUNK = { products: 500, variants: 4000, bytes: 4 * 1024 * 1024 }

/** Catalogue-import record codes → contract quarantine codes. */
export function quarantineCode(code: string): QuarantineCode {
  const map: Record<string, QuarantineCode> = {
    missing_field: "missing_required",
    unknown_field: "schema_invalid",
    invalid_sku: "invalid_identifier",
    invalid_value: "schema_invalid",
    duplicate_external_id: "duplicate_external_id",
    duplicate_sku: "duplicate_sku",
    duplicate_handle: "duplicate_external_id",
    invalid_image: "image_not_allowed",
    invalid_currency: "invalid_currency",
    invalid_price: "invalid_amount",
    invalid_stock: "invalid_quantity",
    invalid_variant: "schema_invalid",
    duplicate_option: "schema_invalid",
    duplicate_option_value: "schema_invalid",
  }
  return Object.prototype.hasOwnProperty.call(map, code)
    ? map[code]
    : "schema_invalid"
}

function parseHosts(v: string | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]+$/.test(h))
}

type Candidate = {
  position: number
  product: CanonicalProduct
  feed: FeedProductOut
  hash: string
}

export class SupplierCatalogueSync implements CatalogueSync {
  constructor(
    private readonly container: MedusaContainer,
    private readonly opts: CatalogueSyncOptions = {}
  ) {}

  private get links(): SupplierCatalogueModuleService {
    return this.container.resolve(SUPPLIER_CATALOGUE_MODULE)
  }

  async applyProducts(
    supplierId: SupplierId,
    products: CanonicalProduct[],
    opts: { run_id: string; apply: boolean; confirm_updates: boolean }
  ): Promise<CatalogueSyncResult> {
    const env = this.opts.env ?? process.env
    const now = this.opts.now ?? (() => new Date())
    const settings = (await this.opts.rules?.(supplierId)) ?? {}
    const rules: CanonicalRules = {
      supplier_id: supplierId,
      currencies: settings.currencies ?? [],
      image_hosts: parseHosts(env.CATALOGUE_IMAGE_HOSTS),
      attribute_keys: settings.attribute_keys,
    }
    const batch = validateProductBatch(products, rules)
    const quarantine: QuarantinedRecord[] = [...batch.quarantine]
    const results: CatalogueSyncResult["results"] = []
    const q = (
      position: number,
      p: CanonicalProduct,
      code: QuarantineCode,
      path: string,
      message: string
    ) =>
      quarantine.push({
        supplier_id: supplierId,
        external_record_id: p.external_product_id,
        position,
        errors: [{ code, path, message }],
      })

    // Identity against stored links (contract 7.1 rules 1 and 3).
    const ext = batch.valid.map((v) => v.product.external_product_id)
    const stored = await this.links.findProductLinks(supplierId, ext)
    const owners = await this.links.findVariantOwners(
      supplierId,
      batch.valid.flatMap((v) =>
        v.product.variants.map((x) => x.external_variant_id)
      )
    )
    const candidates: Candidate[] = []
    const pendingGtin: Candidate[] = []
    for (const { position, product } of batch.valid) {
      const moved = product.variants.find((v) => {
        const owner = owners.get(v.external_variant_id)
        return owner !== undefined && owner !== product.external_product_id
      })
      if (moved) {
        q(
          position,
          product,
          "duplicate_external_id",
          "variants.external_variant_id",
          "variant external id already belongs to another product of this supplier"
        )
        continue
      }
      let feed: FeedProductOut
      try {
        feed = toFeedProduct(product, {
          categories: settings.categories ?? [],
        }).product
      } catch (e) {
        if (!(e instanceof MappingError)) throw e
        q(position, product, e.code, e.path, e.message)
        continue
      }
      const c = { position, product, feed, hash: contentHash(product) }
      // A GTIN change on a known variant is an update that needs confirmation (rule 3).
      const link = stored.get(product.external_product_id)
      const before = new Map<string, string | null>(
        ((link?.variants as any[]) ?? []).map((v) => [
          v.external_variant_id,
          v.gtin ?? null,
        ])
      )
      const gtinChanged = product.variants.some(
        (v) =>
          before.has(v.external_variant_id) &&
          before.get(v.external_variant_id) !== null &&
          before.get(v.external_variant_id) !== (v.gtin ?? null)
      )
      if (gtinChanged && !opts.confirm_updates) pendingGtin.push(c)
      else candidates.push(c)
    }

    // Run the existing importer, chunked under its limits.
    const chunks: Candidate[][] = []
    let cur: Candidate[] = []
    let vars = 0
    let bytes = 0
    for (const c of candidates) {
      const size = Buffer.byteLength(JSON.stringify(c.feed), "utf8")
      if (
        cur.length &&
        (cur.length >= CHUNK.products ||
          vars + c.feed.variants.length > CHUNK.variants ||
          bytes + size > CHUNK.bytes)
      ) {
        chunks.push(cur)
        cur = []
        vars = 0
        bytes = 0
      }
      cur.push(c)
      vars += c.feed.variants.length
      bytes += size
    }
    if (cur.length || !chunks.length) chunks.push(cur)

    const reports: ImportReport[] = []
    for (const chunk of chunks) {
      const content = JSON.stringify({
        format: FEED_FORMAT,
        source: { id: supplierSourceId(supplierId) },
        products: chunk.map((c) => c.feed),
      })
      reports.push(
        await runImport(
          this.container,
          {
            content,
            format: "json",
            apply: opts.apply,
            confirm_updates: opts.confirm_updates,
            profile: "supplier",
            sync_run_id: opts.run_id,
          },
          env
        )
      )
    }

    // Outcomes per product.
    const counts: Record<string, number> = {
      received: products.length,
      quarantined: 0,
      gtin_needs_confirmation: pendingGtin.length,
    }
    const writes: LinkWrite[] = []
    const seenAt = now()
    const toWrite: {
      c: Candidate
      result: string
      product_id?: string
      report: ImportReport
    }[] = []
    chunks.forEach((chunk, i) => {
      const report = reports[i]
      for (const [k, v] of Object.entries(report.counts))
        counts[k] = (counts[k] ?? 0) + v
      const byExt = new Map(report.records.map((r) => [r.external_id, r]))
      for (const c of chunk) {
        const rec = byExt.get(c.product.external_product_id)
        if (!rec || report.fatal) {
          results.push({
            external_product_id: c.product.external_product_id,
            result: "failed",
          })
          continue
        }
        if (rec.action === "invalid") {
          quarantine.push({
            supplier_id: supplierId,
            external_record_id: c.product.external_product_id,
            position: c.position,
            errors: rec.errors.map((e) => ({
              code: quarantineCode(e.code),
              path: e.path,
              message: e.message,
            })),
          })
          continue
        }
        toWrite.push({
          c,
          result: rec.result,
          product_id: rec.product_id,
          report,
        })
      }
    })
    for (const c of pendingGtin)
      toWrite.push({
        c,
        result: "needs_confirmation",
        report: reports[reports.length - 1],
      })

    // Medusa variant IDs of the products the catalogue now holds.
    const productIds = [
      ...new Set(toWrite.map((w) => w.product_id).filter(Boolean)),
    ] as string[]
    const variantIds = new Map<string, string>()
    if (productIds.length) {
      const query = this.container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id", "product_id", "metadata"],
        filters: { product_id: productIds },
      })
      for (const v of data as any[]) {
        const evid = v.metadata?.ac_external_id
        if (typeof evid === "string")
          variantIds.set(`${v.product_id}\u0000${evid}`, v.id)
      }
    }

    if (opts.apply) {
      for (const { c, result, product_id, report } of toWrite) {
        const p = c.product
        const holds = result === "applied" || result === "no_change"
        const known = stored.get(p.external_product_id)
        if (!holds && !known) continue // nothing in the catalogue to link yet
        writes.push({
          supplier_id: supplierId,
          external_product_id: p.external_product_id,
          product_id: product_id ?? known?.product_id ?? null,
          variants: p.variants.map((v) => {
            const g = v.gtin ? validateGtin(v.gtin) : null
            return {
              external_variant_id: v.external_variant_id,
              variant_id: product_id
                ? (variantIds.get(
                    `${product_id}\u0000${v.external_variant_id}`
                  ) ?? null)
                : null,
              sku: c.feed.variants.find(
                (f) => f.external_id === v.external_variant_id
              )!.sku,
              gtin: v.gtin ?? null,
              gtin14: g && g.ok ? g.gtin14 : null,
              brand_mpn: brandMpnKey(p.brand, v.mpn),
            }
          }),
          ...(holds
            ? {
                content: {
                  content_hash: c.hash,
                  provenance: {
                    groups: catalogueProvenance(p),
                    catalogue_import_run_id: report.id,
                    run_id: opts.run_id,
                  },
                  data: linkData(p),
                  catalogue_import_run_id: report.id,
                },
              }
            : {}),
          last_run_id: opts.run_id,
          last_result: result,
          seen_at: seenAt,
          source_updated_at: p.source_updated_at
            ? new Date(p.source_updated_at)
            : null,
          quarantine: null,
        })
      }
      // Quarantined records of products already linked: record the codes only.
      const qExt = quarantine
        .map((r) => r.external_record_id)
        .filter(Boolean) as string[]
      const qLinks = await this.links.findProductLinks(supplierId, qExt)
      for (const r of quarantine) {
        const link = r.external_record_id
          ? qLinks.get(r.external_record_id)
          : undefined
        if (
          !link ||
          writes.some((w) => w.external_product_id === r.external_record_id)
        )
          continue
        writes.push({
          supplier_id: supplierId,
          external_product_id: link.external_product_id,
          product_id: link.product_id,
          variants: [],
          last_run_id: opts.run_id,
          last_result: "quarantined",
          seen_at: seenAt,
          source_updated_at: link.source_updated_at ?? null,
          quarantine: r.errors.map((e) => e.code),
        })
      }
    }

    const saved = writes.length
      ? await this.links.saveLinks(writes)
      : { ids: new Map<string, string>(), created: 0, updated: 0 }
    const contentLinks = writes
      .filter((w) => w.content)
      .map((w) => saved.ids.get(w.external_product_id)!)
    const matches = opts.apply
      ? await this.links.proposeMatchCandidates(contentLinks)
      : 0
    for (const { c, result, product_id } of toWrite)
      results.push({
        external_product_id: c.product.external_product_id,
        result,
        ...(product_id ? { product_id } : {}),
        ...(saved.ids.has(c.product.external_product_id)
          ? { link_id: saved.ids.get(c.product.external_product_id) }
          : {}),
      })
    for (const r of quarantine)
      if (
        r.external_record_id &&
        !results.some((x) => x.external_product_id === r.external_record_id)
      )
        results.push({
          external_product_id: r.external_record_id,
          result: "quarantined",
        })

    counts.quarantined = quarantine.length
    counts.valid = products.length - quarantine.length
    counts.links_created = saved.created
    counts.links_updated = saved.updated
    counts.match_candidates_created = matches
    const failedRuns = reports.filter((r) => r.status === "failed").length
    const status: "completed" | "partial" | "failed" =
      failedRuns === reports.length
        ? "failed"
        : failedRuns || reports.some((r) => r.status === "partial")
          ? "partial"
          : "completed"
    return {
      catalogue_import_run_id: reports[reports.length - 1].id,
      catalogue_import_run_ids: reports.map((r) => r.id),
      status,
      counts,
      quarantine: quarantine.sort(
        (a, b) => (a.position ?? 0) - (b.position ?? 0)
      ),
      results,
    }
  }
}
