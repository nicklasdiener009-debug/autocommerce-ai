import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"
import { CATALOGUE_IMPORT_MODULE } from ".."
import type { HandlePorts, Redirect } from "./handle-migration"

type ProductStore = {
  listProducts(
    filters: Record<string, unknown>,
    config: Record<string, unknown>
  ): Promise<
    { id: string; handle: string; external_id: string | null; title: string }[]
  >
}
type RedirectStore = {
  listProductHandleRedirects(
    filters: Record<string, unknown>,
    config?: Record<string, unknown>
  ): Promise<Redirect[]>
  createProductHandleRedirects(
    data: Omit<Redirect, "id" | "serve"> & { serve: boolean }
  ): Promise<unknown>
  updateProductHandleRedirects(data: {
    id: string
    serve: boolean
  }): Promise<unknown>
  deleteProductHandleRedirects(ids: string[]): Promise<void>
}

/** HandlePorts on the Medusa Product module and the catalogue-import module. */
export function containerHandlePorts(container: MedusaContainer): HandlePorts {
  const products = container.resolve<ProductStore>(Modules.PRODUCT)
  const redirects = container.resolve<RedirectStore>(CATALOGUE_IMPORT_MODULE)
  return {
    listProducts: (skip, take) =>
      products.listProducts(
        {},
        {
          select: ["id", "handle", "external_id", "title"],
          skip,
          take,
          order: { id: "ASC" },
        }
      ),
    productHandle: async (id) =>
      (await products.listProducts({ id }, { select: ["handle"], take: 1 }))[0]
        ?.handle ?? null,
    handleTaken: async (handle) =>
      (
        await products.listProducts(
          { handle },
          { select: ["id"], take: 1, withDeleted: true }
        )
      ).length > 0 ||
      (await redirects.listProductHandleRedirects({ old_handle: handle }))
        .length > 0,
    // Through the workflow, so product.updated reaches caches and indexes.
    updateHandle: async (id, handle) => {
      await updateProductsWorkflow(container).run({
        input: { products: [{ id, handle }] },
      })
    },
    findRedirect: async (old_handle) =>
      (await redirects.listProductHandleRedirects({ old_handle }))[0] ?? null,
    // Written dark: served only after a store opts in (IR-W2-122 M1).
    createRedirect: async (r) => {
      await redirects.createProductHandleRedirects({ ...r, serve: false })
    },
    productChannels: async (id) => {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product",
        fields: ["sales_channels.id"],
        filters: { id },
      } as any)
      return ((data as any[])[0]?.sales_channels ?? [])
        .map((c: any) => c?.id)
        .filter((c: unknown): c is string => typeof c === "string")
    },
    setServe: async (id, serve) => {
      await redirects.updateProductHandleRedirects({ id, serve })
    },
    listRedirects: () =>
      redirects.listProductHandleRedirects(
        {},
        { take: null, order: { id: "ASC" } }
      ),
    deleteRedirect: (id) => redirects.deleteProductHandleRedirects([id]),
  }
}
