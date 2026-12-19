import { SUPPLIER_MODULE } from "../../modules/supplier"
import { SUPPLIER_ORDER_MODULE } from "../../modules/supplier-order"
import type { ReturnInfo } from "../supplier/contract"
import {
  instructionsFrom,
  type ReturnInstructions,
} from "./return-instructions"

type Resolver = { resolve(key: string): any }

/**
 * The instructions for a return: the distinct suppliers of the returned lines
 * (through the order's supplier orders) and their configured return address.
 * Never throws: a lookup failure reads as "missing" (the return still goes
 * on; an admin is asked to fill the address in).
 */
export async function returnInstructionsFor(
  c: Resolver,
  ret: {
    store_id: string
    order_id: string
    lines: { order_line_id: string }[]
  }
): Promise<ReturnInstructions> {
  try {
    const so = c.resolve(SUPPLIER_ORDER_MODULE)
    const sup = c.resolve(SUPPLIER_MODULE)
    const wanted = new Set(ret.lines.map((l) => l.order_line_id))
    const { supplier_orders } = await so.listScoped(
      { store_id: ret.store_id, order_id: ret.order_id },
      { limit: 100 }
    )
    const ids = new Set<string>()
    for (const o of supplier_orders as { id: string; supplier_id: string; status?: string }[]) {
      if (o.status === "cancelled") continue
      const full = await so.getSupplierOrder(o.id, ret.store_id)
      if (
        (full.items as { order_line_id: string }[]).some((i) =>
          wanted.has(i.order_line_id)
        )
      )
        ids.add(o.supplier_id)
    }
    const suppliers: { id: string; return_info?: ReturnInfo | null }[] = []
    for (const id of ids) {
      try {
        const s = await sup.getSupplier(id)
        suppliers.push({ id, return_info: s.return_info ?? null })
      } catch {
        suppliers.push({ id, return_info: null })
      }
    }
    return instructionsFrom(suppliers)
  } catch {
    return { status: "missing", supplier_ids: [] }
  }
}
