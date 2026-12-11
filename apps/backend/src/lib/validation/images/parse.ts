/**
 * Small bounded readers for image headers. No decoding, no dependency: they
 * look at the first bytes only, never allocate more than a few numbers, and
 * every loop advances at least one byte and is capped, so truncated or
 * hostile input ends in `null` or in "format known, size unknown", never in
 * an exception or an endless loop.
 */

export type ImageFormat = "jpeg" | "png" | "webp" | "avif"
export type ImageHeader = {
  format: ImageFormat
  width: number | null
  height: number | null
}

const MAX_BOXES = 256
const MAX_JPEG_SEGMENTS = 512

function u16be(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1]
}
function u32be(b: Uint8Array, o: number): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0
}
function u16le(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8)
}
function ascii(b: Uint8Array, o: number, s: string): boolean {
  if (o + s.length > b.length) return false
  for (let i = 0; i < s.length; i++)
    if (b[o + i] !== s.charCodeAt(i)) return false
  return true
}
function dims(w: number, h: number): Pick<ImageHeader, "width" | "height"> {
  return w > 0 && h > 0
    ? { width: w, height: h }
    : { width: null, height: null }
}

const NO_DIMS = { width: null, height: null } as const

function pngHeader(b: Uint8Array): ImageHeader | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (b.length < 8 || sig.some((v, i) => b[i] !== v)) return null
  if (b.length < 24) return { format: "png", ...NO_DIMS }
  // The first chunk must be IHDR with a 13 byte body.
  if (u32be(b, 8) !== 13 || !ascii(b, 12, "IHDR")) return null
  return { format: "png", ...dims(u32be(b, 16), u32be(b, 20)) }
}

function jpegHeader(b: Uint8Array): ImageHeader | null {
  if (b.length < 3 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff)
    return null
  let pos = 2
  for (let n = 0; n < MAX_JPEG_SEGMENTS; n++) {
    // Next marker: 0xFF, any number of 0xFF fill bytes, then the code.
    while (pos < b.length && b[pos] !== 0xff) pos++
    while (pos < b.length && b[pos] === 0xff) pos++
    if (pos >= b.length) break
    const marker = b[pos++]
    if (
      marker === 0x00 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd8)
    )
      continue // no length field
    if (marker === 0xd9 || marker === 0xda) break // EOI, or scan data before any SOF
    if (pos + 2 > b.length) break
    const len = u16be(b, pos)
    if (len < 2) break
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    if (isSof) {
      if (pos + 7 > b.length) break
      return { format: "jpeg", ...dims(u16be(b, pos + 5), u16be(b, pos + 3)) }
    }
    pos += len
  }
  return { format: "jpeg", ...NO_DIMS }
}

function webpHeader(b: Uint8Array): ImageHeader | null {
  if (!ascii(b, 0, "RIFF") || !ascii(b, 8, "WEBP")) return null
  const unknown = { format: "webp", ...NO_DIMS } as const
  if (ascii(b, 12, "VP8 ")) {
    // Chunk data at 20: 3 byte frame tag, start code 9D 01 2A, 14 bit sizes.
    if (b.length < 30) return unknown
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null
    return {
      format: "webp",
      ...dims(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff),
    }
  }
  if (ascii(b, 12, "VP8L")) {
    if (b.length < 25) return unknown
    if (b[20] !== 0x2f) return null
    const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0
    return {
      format: "webp",
      ...dims((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1),
    }
  }
  if (ascii(b, 12, "VP8X")) {
    if (b.length < 30) return unknown
    const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16))
    const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16))
    return { format: "webp", ...dims(w, h) }
  }
  return null
}

/**
 * Reads `ispe` (image spatial extents) inside meta > iprp > ipco. A file can
 * hold several (tiles, thumbnails); when they differ, or the box limit is
 * reached, the size is unknown rather than guessed. Only the major brand
 * `avif` counts: the storefront's image optimizer accepts no other.
 */
function avifHeader(b: Uint8Array): ImageHeader | null {
  if (b.length < 12 || !ascii(b, 4, "ftyp")) return null
  const ftypSize = u32be(b, 0)
  if (ftypSize < 16) return null
  if (!ascii(b, 8, "avif")) return null

  let boxes = 0
  const sizes: { w: number; h: number }[] = []
  const walk = (start: number, stop: number, depth: number) => {
    let pos = start
    while (pos + 8 <= stop && boxes < MAX_BOXES) {
      boxes++
      let size = u32be(b, pos)
      let header = 8
      if (size === 1) {
        if (pos + 16 > stop || u32be(b, pos + 8) !== 0) return
        size = u32be(b, pos + 12)
        header = 16
      } else if (size === 0) {
        size = stop - pos
      }
      if (size < header) return
      const boxEnd = Math.min(pos + size, stop)
      if (ascii(b, pos + 4, "ispe")) {
        // Full box: 4 bytes version and flags, then width and height.
        if (pos + header + 12 <= boxEnd) {
          sizes.push({
            w: u32be(b, pos + header + 4),
            h: u32be(b, pos + header + 8),
          })
        }
      } else if (depth < 4) {
        if (ascii(b, pos + 4, "meta")) walk(pos + header + 4, boxEnd, depth + 1)
        else if (ascii(b, pos + 4, "iprp") || ascii(b, pos + 4, "ipco"))
          walk(pos + header, boxEnd, depth + 1)
      }
      pos += size
    }
  }
  walk(0, b.length, 0)
  const f = sizes[0]
  const certain =
    f !== undefined &&
    boxes < MAX_BOXES &&
    sizes.every((s) => s.w === f.w && s.h === f.h)
  return { format: "avif", ...(certain ? dims(f.w, f.h) : NO_DIMS) }
}

/** The format by its bytes, with dimensions when they can be read; null when not JPEG, PNG, WebP or AVIF. */
export function readImageHeader(bytes: Uint8Array): ImageHeader | null {
  try {
    return (
      pngHeader(bytes) ??
      jpegHeader(bytes) ??
      webpHeader(bytes) ??
      avifHeader(bytes)
    )
  } catch {
    return null
  }
}
