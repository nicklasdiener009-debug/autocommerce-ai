import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useParams: () => ({ locale: "de" }) }))
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: any) =>
    createElement("a", { href, ...rest }, children),
}))

import ErrorPage from "@/app/[locale]/error"
import { dictionaries } from "@/i18n"
import { locales } from "@/i18n/config"

describe("error page", () => {
  it("renders the localized text, no error details, and a retry button wired to unstable_retry", () => {
    const retry = vi.fn()
    const el = ErrorPage({
      error: new Error("secret stack detail"),
      unstable_retry: retry,
    }) as any
    const html = renderToStaticMarkup(el)
    expect(html).toContain(dictionaries.de.error.title)
    expect(html).toContain('role="alert"')
    expect(html).not.toContain("secret stack detail")
    // find the button's onClick in the element tree
    const button = (el.props.children as any[])
      .flatMap((c) => (Array.isArray(c?.props?.children) ? c.props.children : []))
      .find((c: any) => c?.type === "button")
    expect(button).toBeTruthy()
    button.props.onClick()
    expect(retry).toHaveBeenCalledTimes(1)
  })
})

describe("error and not-found dictionaries", () => {
  it.each(locales)("%s has every error and notFound string", (l) => {
    const d = dictionaries[l]
    for (const k of ["title", "text", "retry", "backHome"] as const)
      expect(d.error[k].length).toBeGreaterThan(0)
    for (const k of ["title", "text", "backHome"] as const)
      expect(d.notFound[k].length).toBeGreaterThan(0)
  })
})
