import type { ExecArgs } from "@medusajs/framework/types"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"
import { imagesWithAlt } from "../modules/catalogue-import/lib/apply"

/**
 * Gives one product the bundled demo image with alt text (AG-015-42, F-05):
 *
 *   PRODUCT_ID=prod_... medusa exec ./src/scripts/set-demo-image.js
 *
 * For rehearsals where no real https image host can be reached from the
 * backend (a sandbox, a closed network). Validation accepts the bundled
 * `/demo/<name>.svg` images without fetching them, but the supplier import
 * refuses them, so they are set here, with the same alt text the import
 * writes. Real products keep real supplier images: never use this for them.
 */
const DEMO_IMAGE = /^\/demo\/[A-Za-z0-9._-]+\.svg$/

export const demoImageInput = (
  id: string,
  title: string,
  url = "/demo/mug.svg"
) => {
  if (!DEMO_IMAGE.test(url)) throw new Error("not a bundled demo image path")
  return {
    selector: { id },
    update: { thumbnail: url, images: imagesWithAlt([url], title) },
  }
}

export default async function setDemoImage({ container }: ExecArgs) {
  const id = process.env.PRODUCT_ID ?? ""
  if (!/^prod_[A-Za-z0-9]+$/.test(id))
    throw new Error("set PRODUCT_ID=prod_...")
  const query = container.resolve("query")
  const { data } = await query.graph({
    entity: "product",
    fields: ["id", "title"],
    filters: { id },
  })
  const product = data[0] as { id: string; title: string } | undefined
  if (!product) throw new Error("product not found")
  await updateProductsWorkflow(container).run({
    input: demoImageInput(product.id, product.title),
  })
  const logger = container.resolve("logger") as { info(m: string): void }
  logger.info(`[set-demo-image] ${product.id}: demo image with alt text set`)
}
