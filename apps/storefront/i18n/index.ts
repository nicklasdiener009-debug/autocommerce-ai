import type { Locale } from "./config"
import { de } from "./de"
import { nl } from "./nl"
import type { Dictionary } from "./types"

export const dictionaries: Record<Locale, Dictionary> = { nl, de }

export function getDictionary(locale: Locale): Dictionary {
  return dictionaries[locale]
}

export { fill } from "./types"
export type { Dictionary } from "./types"
