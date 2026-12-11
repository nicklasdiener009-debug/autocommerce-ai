import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { QuantitySelect } from "@/components/QuantitySelect"

describe("QuantitySelect", () => {
  it("shows a legacy over-limit current quantity without offering larger values", () => {
    const markup = renderToStaticMarkup(
      createElement(QuantitySelect, { defaultValue: 13, max: 10 })
    )
    expect(markup).toContain('<option value="13" selected="">13</option>')
    expect(markup).not.toContain('<option value="14">14</option>')
  })
})
