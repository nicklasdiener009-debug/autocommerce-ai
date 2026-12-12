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
 * as it is and reported as skipped (its row stays). Run this BEFORE the
 * schema down (Migration20261212234500 drops the table) (IR-W2-122 L4).
 *
 * Serving (IR-W2-122 M1): a redirect row is written dark (`serve` false).
 * An old handle contains the supplier id, so a served redirect answers
 * "which product is supplier item X" to anyone. Only a store whose old URLs
 * are indexed opts in, per sales channel, with setRedirectServing.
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
  serve: boolean
}

export type HandlePorts = {
  listProducts(skip: number, take: number): Promise<MigratableProduct[]>
  productHandle(id: string): Promise<string | null>
  handleTaken(handle: string): Promise<boolean>
  updateHandle(id: string, handle: string): Promise<void>
  findRedirect(old_handle: string): Promise<Redirect | null>
  createRedirect(r: Omit<Redirect, "id" | "serve">): Promise<void>
  listRedirects(): Promise<Redirect[]>
  deleteRedirect(id: string): Promise<void>
  productChannels(id: string): Promise<string[]>
  setServe(id: string, serve: boolean): Promise<void>
}

/** Called once per failed product: its id and the error class name or code, never the message. */
export type OnError = (product_id: string, code: string) => void

const errorCode = (e: unknown): string => {
  const c = (e as { code?: unknown; type?: unknown; name?: unknown }) ?? {}
  const v = c.code ?? c.type ?? c.name
  return typeof v === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : "error"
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
  opts: {
    dry?: boolean
    page?: number
    make?: (title: string) => string
    onError?: OnError
  } = {}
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
      } catch (e) {
        counts.failed++
        opts.onError?.(p.id, errorCode(e))
      }
    }
    if (rows.length < page) break
  }
  return counts
}

export async function migrateHandlesDown(
  ports: HandlePorts,
  opts: { dry?: boolean; onError?: OnError } = {}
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
    } catch (e) {
      counts.failed++
      opts.onError?.(r.product_id, errorCode(e))
    }
  }
  return counts
}

/**
 * Turns serving of old-handle redirects on or off for the products in the
 * given sales channels (one store's opt-in, IR-W2-122 M1). Rows of products
 * in other channels are left as they are (skipped). Needs at least one
 * channel, so it can never switch every store at once.
 */
export async function setRedirectServing(
  ports: HandlePorts,
  opts: {
    channels: readonly string[]
    serve: boolean
    dry?: boolean
    onError?: OnError
  }
): Promise<MigrationCounts> {
  const wanted = new Set(opts.channels.filter((c) => !!c))
  if (wanted.size === 0)
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "name at least one sales channel"
    )
  const counts: MigrationCounts = { migrated: 0, skipped: 0, failed: 0 }
  for (const r of await ports.listRedirects()) {
    try {
      const mine = (await ports.productChannels(r.product_id)).some((c) =>
        wanted.has(c)
      )
      if (!mine) {
        counts.skipped++
        continue
      }
      if (!opts.dry && r.serve !== opts.serve)
        await ports.setServe(r.id, opts.serve)
      counts.migrated++
    } catch (e) {
      counts.failed++
      opts.onError?.(r.product_id, errorCode(e))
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
  if (!r || !r.serve) return null
  const current = await ports.productHandle(r.product_id)
  return current && current !== old_handle ? current : null
}
