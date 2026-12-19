/**
 * Image mirror back-fill (B169-11): products imported before the mirror still
 * hold supplier URLs. For each product with a foreign image URL the images are
 * mirrored once; a failure leaves the product WITHOUT that image, never with
 * the supplier URL (DEC supplier-images). Idempotent: URLs already under our
 * mirror prefix are kept untouched, so a second run changes nothing.
 * Pure logic with ports; the CLI is src/scripts/image-mirror-backfill.ts.
 */
export type BackfillProduct = {
  id: string
  title: string
  thumbnail?: string | null
  images: { url: string }[]
}

export type BackfillPorts = {
  /** Next page of products after `afterId` (id order). */
  page(afterId: string | null, limit: number): Promise<BackfillProduct[]>
  mirror(urls: string[]): Promise<string[]>
  /** Writes the new image list (mirrored URLs only); called only with apply. */
  update(id: string, title: string, images: string[]): Promise<void>
}

export type BackfillReport = {
  dry_run: boolean
  scanned: number
  already_mirrored: number
  to_mirror: number
  updated: number
  emptied: number
  failed_images: number
  errors: number
}

const isOurs = (url: string, prefix: string) =>
  url === prefix ||
  url.startsWith(`${prefix}/`) ||
  (url.startsWith("/") && !url.startsWith("//"))

export async function runImageBackfill(
  ports: BackfillPorts,
  opts: { prefix: string; apply: boolean; pageSize?: number; limit?: number }
): Promise<BackfillReport> {
  const r: BackfillReport = {
    dry_run: !opts.apply,
    scanned: 0,
    already_mirrored: 0,
    to_mirror: 0,
    updated: 0,
    emptied: 0,
    failed_images: 0,
    errors: 0,
  }
  let after: string | null = null
  for (;;) {
    const batch = await ports.page(after, opts.pageSize ?? 50)
    if (!batch.length) break
    after = batch[batch.length - 1].id
    for (const p of batch) {
      if (opts.limit !== undefined && r.scanned >= opts.limit) return r
      r.scanned++
      const urls = p.images.map((i) => i.url)
      const foreign = urls.filter((u) => !isOurs(u, opts.prefix))
      if (!foreign.length) {
        r.already_mirrored++
        continue
      }
      r.to_mirror++
      if (!opts.apply) continue
      try {
        // our own images stay; each foreign one becomes our copy or nothing
        const out: string[] = []
        for (const u of urls) {
          if (isOurs(u, opts.prefix)) {
            out.push(u)
            continue
          }
          const got = await ports.mirror([u])
          if (got.length) out.push(...got)
          else r.failed_images++
        }
        await ports.update(p.id, p.title, out)
        r.updated++
        if (!out.length) r.emptied++
      } catch {
        r.errors++
      }
    }
  }
  return r
}
