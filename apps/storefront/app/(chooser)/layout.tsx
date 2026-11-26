import type { Metadata } from "next"
import "../globals.css"

export const metadata: Metadata = {
  title: "AutoCommerce Demo",
  robots: { index: false, follow: false },
}

/** Root layout for `/` only: the bilingual market chooser. */
export default function ChooserLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="nl">
      <body>
        <main id="main">{children}</main>
      </body>
    </html>
  )
}
