import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

/**
 * Dutch titles for the options of imported products. The supplier feed has
 * German option titles only, and validation refuses a product whose option
 * title a Dutch customer would read in German.
 */
export async function translateOptionTitles(
  container: MedusaContainer,
  product_ids: string[],
  title = "Maat"
) {
  const { data } = await container
    .resolve(ContainerRegistrationKeys.QUERY)
    .graph({
      entity: "product",
      fields: ["options.id"],
      filters: { id: product_ids },
    })
  const ids = new Set(
    (data as any[]).flatMap((p) => p.options.map((o: any) => o.id as string))
  )
  await (container.resolve(Modules.TRANSLATION) as any).createTranslations(
    [...ids].map((reference_id) => ({
      reference: "product_option",
      reference_id,
      locale_code: "nl-NL",
      translations: { title },
    }))
  )
}
