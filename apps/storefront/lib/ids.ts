// Medusa IDs from forms (variant, line item). Anything else is refused, so a
// crafted value such as ".." can never change which Store API route is called.
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

export function readId(
  input: { get(name: string): unknown },
  name: string
): string | null {
  const value = input.get(name)
  return typeof value === "string" && ID_PATTERN.test(value) ? value : null
}
