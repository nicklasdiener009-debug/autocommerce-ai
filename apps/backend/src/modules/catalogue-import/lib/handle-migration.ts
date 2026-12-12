import { MedusaError } from "@medusajs/framework/utils"
import { defaultHandle, legacyDefaultHandle } from "./validate"

/**
 * Handle migration (B127-07, IR-W2-118 M1). Products imported without a feed
 * handle got `imp-<source>-<supplier id slug>`, which shows the supplier and
 * its product id in the public URL, the store API and the product feed.
 *
 * up: every product whose handle is exactly that legacy default of its own
 * `external_id` (`<source>:<supplier id>`) gets `<title slug>-<random>`; the
 * redirect row (old -> new) is written FIRST, so a crash between the two
 * writes is finished by the next run with the same new handle. Feed-given
 * handles and products created by hand are never touched. Idempotent.
 *
 * down: every redirect row whose product still has the new handle gets its
 * old handle back and the row is deleted. A product renamed since is left
 * as it is and reported as skipped (its row stays).
 */

export type MigratableProduct = {
  id: string
  handle: string
  external_id: string | null
  title: string
}

export type Redirect = {
  id: string
  old_handle: string
  new_handle: string
  product_id: string
}

export type HandlePorts = {
  listProducts(skip: number, take: number): Promise<MigratableProduct[]>
  productHandle(id: string): Promise<string | null>
  handleTaken(handle: string): Promise<boolean>
  updateHandle(id: string, handle: string): Promise<void>
  findRedirect(old_handle: string): Promise<Redirect | null>
  createRedirect(r: Omit<Redirect, "id">): Promise<void>
  listRedirects(): Promise<Redirect[]>
  deleteRedirect(id: string): Promise<void>
}

export type MigrationCounts = {
  migrated: number
  skipped: number
  failed: number
}

/** True when `handle` is the legacy default derived from `external_id`. */
export function isLegacyHandle(
  handle: string,
  external_id: string | null
): boolean {
  if (!external_id) return false
  const at = external_id.indexOf(":")
  if (at <= 0) return false
  return (
    handle ===
    legacyDefaultHandle(external_id.slice(0, at), external_id.slice(at + 1))
  )
}

async function freshHandle(
  ports: HandlePorts,
  title: string,
  make: (title: string) => string
): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const h = make(title)
    if (!(await ports.handleTaken(h))) return h
  }
  throw new MedusaError(MedusaError.Types.CONFLICT, "no free handle")
}

export async function migrateHandlesUp(
  ports: HandlePorts,
  opts: { dry?: boolean; page?: number; make?: (title: string) => string } = {}
): Promise<MigrationCounts> {
  const page = opts.page ?? 200
  const make = opts.make ?? ((t: string) => defaultHandle(t))
  const counts: MigrationCounts = { migrated: 0, skipped: 0, failed: 0 }
  for (let skip = 0; ; skip += page) {
    const rows = await ports.listProducts(skip, page)
    for (const p of rows) {
      if (!isLegacyHandle(p.handle, p.external_id)) {
        counts.skipped++
        continue
      }
      if (opts.dry) {
        counts.migrated++
        continue
      }
      try {
        const prior = await ports.findRedirect(p.handle)
        const next =
          prior && prior.product_id === p.id
            ? prior.new_handle
            : await freshHandle(ports, p.title, make)
        if (!prior)
          await ports.createRedirect({
            old_handle: p.handle,
            new_handle: next,
            product_id: p.id,
          })
        else if (prior.product_id !== p.id)
          throw new MedusaError(
            MedusaError.Types.CONFLICT,
            "redirect belongs to another product"
          )
        await ports.updateHandle(p.id, next)
        counts.migrated++
      } catch {
        counts.failed++
      }
    }
    if (rows.length < page) break
  }
  return counts
}

export async function migrateHandlesDown(
  ports: HandlePorts,
  opts: { dry?: boolean } = {}
): Promise<MigrationCounts> {
  const counts: MigrationCounts = { migrated: 0, skipped: 0, failed: 0 }
  for (const r of await ports.listRedirects()) {
    try {
      const current = await ports.productHandle(r.product_id)
      if (current !== null && current !== r.new_handle) {
        counts.skipped++
        continue
      }
      if (opts.dry) {
        counts.migrated++
        continue
      }
      if (current !== null) await ports.updateHandle(r.product_id, r.old_handle)
      await ports.deleteRedirect(r.id)
      counts.migrated++
    } catch {
      counts.failed++
    }
  }
  return counts
}

/**
 * The current handle for an old one, or null. Used by the store redirect
 * route; the caller still applies the store's own visibility rules.
 */
export async function resolveOldHandle(
  ports: Pick<HandlePorts, "findRedirect" | "productHandle">,
  old_handle: string
): Promise<string | null> {
  const r = await ports.findRedirect(old_handle)
  if (!r) return null
  const current = await ports.productHandle(r.product_id)
  return current && current !== old_handle ? current : null
}
