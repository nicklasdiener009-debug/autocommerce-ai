import { notFound } from "next/navigation"
import { locale as rootLocale } from "next/root-params"
import { isLocale, type Locale } from "@/i18n/config"

/** The `[locale]` root parameter, or a 404 for anything but nl/de. */
export async function pageLocale(): Promise<Locale> {
  const value = await rootLocale()
  if (!isLocale(value)) notFound()
  return value
}
