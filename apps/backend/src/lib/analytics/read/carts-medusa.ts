import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import {
  STORE_LAUNCH_MODULE,
  type StoreLaunchModuleService,
} from "../../../modules/store-launch"
import type { CartCountPorts, RawCart, RawOrderAccess } from "./carts"
import type { CartCountsWiring } from "./report"

/**
 * Wiring of `CartCountPorts` to Medusa (AG-008-05b). Read calls only. Carts
 * come with their lines including soft-deleted rows; `order_access` rows are
 * live ones only. No address, email or customer field is asked for.
 */

/** Most cart rows one report reads; more fails the cart section only. */
export const MAX_CART_ROWS = 20000
export class CartReadTooLarge extends Error {
  readonly code = "cart_read_too_large"
  constructor() {
    super("too many carts in the period")
  }
}

const PAGE = 200
const CHUNK = 500

const CART_FIELDS = ["id", "sales_channel_id", "created_at", "items.product_id"]

export function containerCartCountPorts(
  container: MedusaContainer
): CartCountPorts {
  const query = () => container.resolve(ContainerRegistrationKeys.QUERY) as any
  const profiles = () =>
    container.resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)

  async function pages(
    entity: string,
    fields: string[],
    filters: Record<string, unknown>,
    withDeleted: boolean
  ): Promise<any[]> {
    const out: any[] = []
    for (let skip = 0; ; skip += PAGE) {
      const { data } = await query().graph({
        entity,
        fields,
        filters,
        pagination: { skip, take: PAGE, order: { id: "ASC" } },
        ...(withDeleted ? { withDeleted: true } : {}),
      })
      out.push(...data)
      if (out.length > MAX_CART_ROWS) throw new CartReadTooLarge()
      if (data.length < PAGE) return out
    }
  }

  const chunks = async <T>(
    ids: string[],
    read: (chunk: string[]) => Promise<T[]>
  ): Promise<T[]> => {
    const out: T[] = []
    for (let i = 0; i < ids.length; i += CHUNK)
      out.push(...(await read(ids.slice(i, i + CHUNK))))
    return out
  }

  return {
    getStore: (id) => profiles().getStore(id),
    // Lines include soft-deleted rows, so a removed line still counts. The
    // cart itself must be live.
    async carts(f): Promise<RawCart[]> {
      return pages(
        "cart",
        CART_FIELDS,
        {
          sales_channel_id: f.sales_channel_id,
          created_at: {
            $gte: f.created_from.toISOString(),
            $lt: f.created_to.toISOString(),
          },
          ...(f.product_ids ? { items: { product_id: f.product_ids } } : {}),
        },
        true
      )
    },
    currentCarts: (ids) =>
      chunks(ids, (chunk) => pages("cart", CART_FIELDS, { id: chunk }, false)),
    orderAccess: (ids) =>
      chunks(ids, (chunk) =>
        pages("order_access", ["id", "cart_id"], { cart_id: chunk }, false)
      ) as Promise<RawOrderAccess[]>,
  }
}

/**
 * The cart-count wiring of the store that owns a sales channel, or undefined
 * when that channel has no store profile (no counts, no field).
 */
export async function cartCountsWiring(
  container: MedusaContainer,
  sales_channel_id: string
): Promise<CartCountsWiring | undefined> {
  try {
    const store = await container
      .resolve<StoreLaunchModuleService>(STORE_LAUNCH_MODULE)
      .findStoreByChannel(sales_channel_id)
    return store
      ? { store: store.id, ports: containerCartCountPorts(container) }
      : undefined
  } catch (e) {
    // The cart section is optional: report it as unavailable, not the report.
    const fail = async (): Promise<never> => {
      throw e
    }
    return {
      store: "",
      ports: {
        getStore: fail,
        carts: fail,
        currentCarts: fail,
        orderAccess: fail,
      },
    }
  }
}
