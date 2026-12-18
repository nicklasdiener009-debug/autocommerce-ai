import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import {
  EXPORT_KINDS,
  EXPORT_MAX_ROWS,
  exceptionsCsv,
  inRange,
  ordersCsv,
  refundsCsv,
  type ExportKind,
  type OrderExportRow,
} from "../../../../../lib/ops/export-csv"
import { exceptions } from "../../exceptions/shared"
import { parse } from "../../lifecycle/shared"
import { id, sendError } from "../../finance/shared"
import { postPurchaseService } from "../../post-purchase/shared"
import { requireUser } from "../../order-ops/shared"

const isoDate = z.iso.datetime({ offset: true })
const query = z.strictObject({
  store_id: id,
  from: isoDate.optional(),
  to: isoDate.optional(),
})

const PAGE = 200

function tooLarge(res: MedusaResponse) {
  res.status(400).json({
    code: "range_too_large",
    message: `more than ${EXPORT_MAX_ROWS} rows; narrow the period`,
  })
}

/**
 * GET /admin/ac/exports/{orders|refunds|exceptions}?store_id&from&to
 * CSV for the owner (signed-in admin users only, store-scoped; B156-07: a
 * secret API key gets 403, the orders file holds buyer e-mails and names;
 * every download, refused ones too, is audited as admin.sensitive_read).
 * RFC 4180,
 * injection-safe; 400 `range_too_large` above EXPORT_MAX_ROWS rows. Only the
 * orders export carries personal data (buyer e-mail and shipping name).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  if (!(await requireUser(req, res))) return
  const kind = req.params?.kind as ExportKind
  if (!EXPORT_KINDS.includes(kind)) {
    res.status(404).json({ code: "not_found", message: "export not found" })
    return
  }
  const q = parse(query, req.query, res)
  if (!q) return
  try {
    let body: string
    if (kind === "orders") {
      const gql = req.scope.resolve(ContainerRegistrationKeys.QUERY)
      const filters: Record<string, unknown> = { sales_channel_id: q.store_id }
      if (q.from || q.to)
        filters.created_at = {
          ...(q.from ? { $gte: new Date(q.from) } : {}),
          ...(q.to ? { $lte: new Date(q.to) } : {}),
        }
      const { data } = await gql.graph({
        entity: "order",
        fields: [
          "id",
          "display_id",
          "created_at",
          "status",
          "currency_code",
          "total",
          "email",
          "shipping_address.first_name",
          "shipping_address.last_name",
          "shipping_address.country_code",
        ],
        filters,
        pagination: {
          take: EXPORT_MAX_ROWS + 1,
          skip: 0,
          order: { created_at: "ASC" },
        },
      })
      if (data.length > EXPORT_MAX_ROWS) return tooLarge(res)
      body = ordersCsv(data as unknown as OrderExportRow[])
    } else if (kind === "refunds") {
      const all = []
      for (let offset = 0; ; offset += PAGE) {
        const rows = await postPurchaseService(req).listRefunds({
          store_id: q.store_id,
          limit: PAGE,
          offset,
        })
        all.push(...rows)
        if (rows.length < PAGE || all.length > EXPORT_MAX_ROWS * 4) break
      }
      const inside = inRange(all, (r) => r.created_at, q.from, q.to)
      if (inside.length > EXPORT_MAX_ROWS) return tooLarge(res)
      body = refundsCsv(inside)
    } else {
      const all = []
      for (let offset = 0; ; offset += PAGE) {
        const { exceptions: rows } = await exceptions(req).list({
          store_id: q.store_id,
          limit: PAGE,
          offset,
        })
        all.push(...rows)
        if (rows.length < PAGE || all.length > EXPORT_MAX_ROWS * 4) break
      }
      const inside = inRange(all, (r) => r.created_at, q.from, q.to)
      if (inside.length > EXPORT_MAX_ROWS) return tooLarge(res)
      body = exceptionsCsv(inside)
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8")
    res.setHeader("Content-Disposition", `attachment; filename="${kind}.csv"`)
    res.setHeader("Cache-Control", "no-store")
    res.status(200).send(body)
  } catch (e) {
    sendError(res, e)
  }
}
