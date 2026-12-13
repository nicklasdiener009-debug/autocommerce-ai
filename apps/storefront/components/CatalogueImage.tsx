import Image from "next/image"
import { isRemoteImage } from "@/lib/catalogue-image"

/**
 * Catalogue image with a fixed intrinsic size, so the layout never shifts.
 * Local SVG placeholders are served as they are; allow-listed remote images go
 * through the image optimizer. A remote image that fails to load shows the
 * browser's broken-image box inside the same reserved space.
 * `priority` marks the likely LCP image: it is preloaded, loaded eagerly and
 * fetched with high priority (Next 16 deprecates the Image `priority` prop in
 * favour of `preload`, B137-04). All other images load lazily.
 */
export function CatalogueImage({
  src,
  alt,
  size,
  sizes,
  priority,
  className,
}: {
  src: string
  alt: string
  size: number
  sizes: string
  priority?: boolean
  className?: string
}) {
  const remote = isRemoteImage(src)
  return (
    <Image
      src={src}
      alt={alt}
      width={size}
      height={size}
      sizes={sizes}
      unoptimized={!remote}
      preload={priority}
      fetchPriority={priority ? "high" : undefined}
      className={className}
    />
  )
}
