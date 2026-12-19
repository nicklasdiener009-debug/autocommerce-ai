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
