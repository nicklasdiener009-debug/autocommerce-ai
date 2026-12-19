import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { CATALOGUE_IMPORT_MODULE } from "../../../../modules/catalogue-import"
import { keyStore } from "../support/shared"

export const PRODUCT_REDIRECT_PATH = "/store/ac/product-redirect"

const HANDLE = /^[a-z0-9]+(-[a-z0-9]+)*$/

type Redirects = {
  listProductHandleRedirects(
    filters: Record<string, unknown>,
    config?: Record<string, unknown>
  ): Promise<{ product_id: string }[]>
}

/**
 * GET /store/ac/product-redirect?handle=<old handle> (B127-07): the current
 * handle of a product whose old handle was replaced by the handle migration,
 * so the storefront answers an old URL with a permanent redirect. Only for a
 * published product in the sales channel of the publishable key, and only
 * for a redirect its store opted in to (`serve`, IR-W2-122 M1); anything
 * else is 404 `not_found` (no hint whether the handle ever existed).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const raw = (req.query as Record<string, unknown>).handle
  const channel = keyStore(req)
  const notFound = () =>
    res.status(404).json({ code: "not_found", message: "no such product" })
  if (
    !channel ||
    typeof raw !== "string" ||
    raw.length > 100 ||
    !HANDLE.test(raw)
  )
    return notFound()
  const redirects = req.scope.resolve<Redirects>(CATALOGUE_IMPORT_MODULE)
  const [row] = await redirects.listProductHandleRedirects(
    // Only redirects a store opted in to (IR-W2-122 M1).
    { old_handle: raw, serve: true },
    { select: ["product_id"], take: 1 }
  )
  if (!row) return notFound()
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "product",
    fields: ["handle", "status", "sales_channels.id"],
    filters: { id: row.product_id },
  } as any)
  const p = (data as any[])[0]
  if (
    !p ||
    p.status !== "published" ||
    p.handle === raw ||
    !(p.sales_channels ?? []).some((c: any) => c?.id === channel)
  )
    return notFound()
  res.setHeader("Cache-Control", "public, max-age=900")
  res.setHeader("Vary", "x-publishable-api-key")
  res.status(200).json({ handle: p.handle })
}
