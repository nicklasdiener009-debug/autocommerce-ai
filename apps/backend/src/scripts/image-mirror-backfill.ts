import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"
import { imageMirrorFor, mirrorBaseUrl } from "../lib/image-mirror"
import {
  runImageBackfill,
  type BackfillProduct,
} from "../lib/image-mirror/backfill"
import { imagesWithAlt } from "../modules/catalogue-import/lib/apply"

/**
 * Mirrors supplier image URLs that existing products still hold (B169-11):
 *
 *   pnpm --filter @autocommerce/backend image-mirror:backfill            (dry run)
 *   IMAGE_MIRROR_BACKFILL_APPLY=1 pnpm ... image-mirror:backfill         (writes)
 *   IMAGE_MIRROR_BACKFILL_LIMIT=20 limits products per run.
 *
 * Needs IMAGE_MIRROR_SOURCE_HOSTS, IMAGE_MIRROR_DIR and IMAGE_MIRROR_BASE_URL
 * like the import. Rate limited by the mirror client (120 requests/min). A
 * product whose image cannot be mirrored loses that image; the supplier URL
 * is never kept. Idempotent. Prints counts only.
 */
export default async function imageMirrorBackfill({ container }: ExecArgs) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const apply = process.env.IMAGE_MIRROR_BACKFILL_APPLY === "1"
  const limit = process.env.IMAGE_MIRROR_BACKFILL_LIMIT
  const mirror = imageMirrorFor("backfill")
  const report = await runImageBackfill(
    {
      page: async (afterId, take) => {
        const { data } = await query.graph({
          entity: "product",
          fields: ["id", "title", "thumbnail", "images.url"],
          filters: afterId ? { id: { $gt: afterId } } : {},
          pagination: { take, order: { id: "ASC" } },
        })
        return data as BackfillProduct[]
      },
      mirror,
      update: async (id, title, images) => {
        await updateProductsWorkflow(container).run({
          input: {
            selector: { id },
            update: {
              thumbnail: images[0] ?? null,
              images: imagesWithAlt(images, title),
            },
          },
        })
      },
    },
    {
      prefix: mirrorBaseUrl(),
      apply,
      limit: limit ? Number(limit) : undefined,
    }
  )
  console.info(`image-mirror-backfill ${JSON.stringify(report)}`)
}
