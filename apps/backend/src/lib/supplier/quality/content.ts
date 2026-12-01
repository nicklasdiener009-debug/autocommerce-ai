import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type {
  ProductContentPort,
  ProductContentView,
} from "../orchestrator/ports"

/**
 * Read-only Medusa facts for the quality score: German base content on the
 * product, Dutch content from the Translation Module (as the catalogue
 * importer writes them), image count. Nothing is written.
 */
export function medusaContentPort(
  container: MedusaContainer
): ProductContentPort {
  return {
    async contentOf(ids) {
      const out = new Map<string, ProductContentView>()
      if (!ids.length) return out
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["id", "title", "description", "images.id"],
        filters: { id: ids },
      })
      for (const p of data as any[]) {
        out.set(p.id, {
          product_id: p.id,
          de: { title: p.title, description: p.description },
          nl: {},
          images: (p.images ?? []).length,
        })
      }
      const translation = container.resolve(Modules.TRANSLATION) as any
      const rows = await translation.listTranslations(
        { reference_id: ids, reference: "product", locale_code: "nl-NL" },
        { take: null }
      )
      for (const t of rows) {
        const v = out.get(t.reference_id)
        if (v) {
          v.nl = {
            title: t.translations?.title ?? null,
            description: t.translations?.description ?? null,
          }
        }
      }
      return out
    },
  }
}
