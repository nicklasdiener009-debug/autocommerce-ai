import { createHash } from "node:crypto"

/**
 * Images for an update (B169-11, IR-203): a mirror that fails for every image
 * leaves the product without images, never with the supplier URLs. Only a
 * supplier feed that carries no images at all keeps the existing ones.
 */
export async function resolveUpdateImages(
  ctx: { supplier?: boolean; mirror?: (urls: string[]) => Promise<string[]> },
  urls: string[]
): Promise<{ set: boolean; images: string[]; thumbnail: string | null }> {
  if (ctx.supplier && !urls.length)
    return { set: false, images: [], thumbnail: null }
  const images = ctx.mirror ? await ctx.mirror(urls) : urls
  // null, not undefined: Medusa ignores undefined and would keep the old (supplier) thumbnail
  return { set: true, images, thumbnail: images[0] ?? null }
}

/**
 * Fingerprint of the feed's image URLs, kept in metadata.ac_import.images_src
 * when a mirror is active. Stored images are our own copies and never equal
 * the feed URLs, so change detection compares this instead; a product without
 * it (legacy, or a mirror that did not finish) is compared by URL and so is
 * retried.
 */
export function imagesSource(urls: string[]): string {
  return createHash("sha256").update(urls.join("|")).digest("hex")
}
