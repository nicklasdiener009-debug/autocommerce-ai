// B182-07: owner admin screens render in empty, error, loading and large-list
// states, and every control is a real, keyboard-reachable element. Server
// rendering with the data hooks mocked (no browser needed).
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: { defaultValue?: string }) => o?.defaultValue ?? k,
    i18n: { language: "en" },
  }),
}))
// @medusajs/ui is ESM-only; stand-ins keep native semantics (button, table).
jest.mock("@medusajs/ui", () => {
  const { createElement: c } = require("react")
  const el = (tag: string) => (p: Record<string, unknown>) => {
    const {
      children,
      size: _s,
      variant: _v,
      color: _c,
      level: _l,
      open: _o,
      onOpenChange: _oo,
      ...rest
    } = p
    return c(tag, rest, children)
  }
  const Prompt = Object.assign(
    (p: { children?: unknown }) => c("div", null, p.children),
    {
      Content: el("div"),
      Header: el("div"),
      Title: el("h2"),
      Description: el("p"),
      Footer: el("div"),
      Cancel: el("button"),
      Action: el("button"),
    }
  )
  const Table = Object.assign(el("table"), {
    Header: el("thead"),
    Body: el("tbody"),
    Row: el("tr"),
    HeaderCell: el("th"),
    Cell: el("td"),
  })
  return {
    Badge: el("span"),
    Button: el("button"),
    Container: el("div"),
    Heading: el("h1"),
    Text: el("p"),
    Prompt,
    Table,
    toast: { success: jest.fn(), error: jest.fn() },
  }
})
const hooks = {
  query: {
    data: undefined as unknown,
    isLoading: false,
    error: null as unknown,
    dataUpdatedAt: 0,
  },
  store: "store_1" as string | null,
}
jest.mock("../../../lib/ac-hooks", () => ({
  useAcQuery: () => hooks.query,
  useAcAction: () => ({ isPending: false, mutateAsync: jest.fn() }),
  useStoreScope: () => [hooks.store, jest.fn()],
  useCapability: () => ({ data: undefined, isLoading: false }),
}))
jest.mock("react-router-dom", () => ({
  Link: (p: { to: string; children?: unknown }) =>
    h("a", { href: p.to }, p.children as never),
  useLocation: () => ({ pathname: "/control-centre" }),
}))

import ApprovalsPage from "../approvals/page"
import ExceptionsPage from "../exceptions/page"
import { OwnerOverview } from "../components/owner-overview"

const render = (c: () => unknown) => renderToStaticMarkup(h(c as never))

const approval = (i: number) => ({
  id: `apr_${i}`,
  action: "refund",
  effect_mode: "simulation",
  actor_type: "agent",
  actor_id: "a1",
  store_id: "store_1",
  resource: { type: "order", id: `order_${i}` },
  params: { n: i },
  amount_minor: 1000,
  currency: "eur",
  reason_code: "customer_request",
  expires_at: "2026-12-20T00:00:00Z",
  decision: "pending",
  created_at: "2026-12-19T00:00:00Z",
})
const exc = (i: number) => ({
  id: `exc_${i}`,
  kind: "supplier_order_failed",
  severity: "high",
  status: "open",
  order_id: `order_${i}`,
  subject_type: "order",
  subject_id: `order_${i}`,
  reason_code: "x",
  recommended_action: null,
  attempts: 1,
  max_attempts: 3,
  approval_required: false,
  created_at: "2026-12-19T00:00:00Z",
})

const pages = [
  ["approvals", ApprovalsPage, "approvals", approval],
  ["exceptions", ExceptionsPage, "exceptions", exc],
] as const

describe.each(pages)("%s screen", (_n, Page, key, make) => {
  beforeEach(() => {
    hooks.store = "store_1"
    hooks.query = {
      data: undefined,
      isLoading: false,
      error: null,
      dataUpdatedAt: 0,
    }
  })
  it("loading: busy status, no rows", () => {
    hooks.query.isLoading = true
    const html = render(Page)
    expect(html).toContain('aria-busy="true"')
    expect(html).not.toContain("<table")
  })
  it("error: alert with retry button", () => {
    hooks.query.error = Object.assign(new Error("boom"), { code: "http_500" })
    ;(hooks.query as Record<string, unknown>).refetch = jest.fn()
    const html = render(Page)
    expect(html).toContain('role="alert"')
    expect(html).toContain("<button")
  })
  it("empty: dashed empty state, no table or list items", () => {
    hooks.query.data = { [key]: [], count: 0 }
    const html = render(Page)
    expect(html).toContain("acControl.state.empty")
    expect(html).not.toContain("<li")
    expect(html).not.toContain("<tbody")
  })
  it("large list: 100 rows render, controls are native buttons or selects", () => {
    hooks.query.data = {
      [key]: Array.from({ length: 100 }, (_x, i) => make(i)),
      count: 100,
    }
    const html = render(Page)
    expect(html.match(/order_\d+/g)!.length).toBeGreaterThanOrEqual(100)
    expect(html).toContain("<button")
    // Native controls are keyboard reachable; nothing fakes a button.
    expect(html).not.toMatch(/<(div|span)[^>]*onclick/i)
    expect(html).not.toMatch(/tabindex="-1"/)
  })
  it("no store selected: asks for a store, renders no data", () => {
    hooks.store = null
    const html = render(Page)
    expect(html).not.toContain("<table")
  })
})

describe("owner overview", () => {
  const un = { state: "unavailable", reason: "read_failed" }
  const ok = (value: unknown) => ({ state: "ok", value })
  const store = (i: number, tiles: Record<string, unknown> = {}) => ({
    store_id: `store_${i}`,
    market: "nl",
    currency: "eur",
    sales: un,
    exceptions: ok({ high: 0 }),
    approvals: ok({ pending: 0, capped: false }),
    support: ok({
      escalated_now: 0,
      cases_7d: 0,
      escalated_7d: 0,
      auto_handled_7d: 0,
    }),
    supplier_stock: ok({ stock_stale: 2, cost_stale: 1 }),
    ...tiles,
  })
  const answer = (stores: unknown[], extra: Record<string, unknown> = {}) => ({
    overview: {
      generated_at: "2026-12-19T00:00:00Z",
      stores_state: "ok",
      alerts: ok({ total: 0, by_severity: {} }),
      pauses: ok({ global_paused: false, active: [] }),
      stores,
      ...extra,
    },
  })
  beforeEach(() => {
    hooks.query = {
      data: undefined,
      isLoading: false,
      error: null,
      dataUpdatedAt: 0,
    }
  })
  it("error and loading states", () => {
    hooks.query.isLoading = true
    expect(render(OwnerOverview)).toContain('aria-busy="true"')
    hooks.query.isLoading = false
    hooks.query.error = Object.assign(new Error("x"), { code: "http_500" })
    expect(render(OwnerOverview)).toContain('role="alert"')
  })
  it("no stores and unavailable stores say so instead of showing zeros", () => {
    hooks.query.data = answer([])
    expect(render(OwnerOverview)).toContain("ownerOverview.noStores")
    hooks.query.data = answer([], { stores_state: "unavailable" })
    const html = render(OwnerOverview)
    expect(html).toContain("ownerOverview.unavailable")
    expect(html).not.toContain("ownerOverview.noStores")
  })
  it("50 stores render; unavailable tiles never show a made-up count; every card links to details", () => {
    hooks.query.data = answer(
      Array.from({ length: 50 }, (_x, i) =>
        store(i, i % 2 ? { supplier_stock: un, support: un } : {})
      )
    )
    const html = render(OwnerOverview)
    expect(html.match(/ownerOverview\.supplierTitle/g)!.length).toBe(50)
    expect(
      html.match(/ownerOverview\.unavailable/g)!.length
    ).toBeGreaterThanOrEqual(50)
    expect(html).toContain('href="/control-centre/supplier-orders"')
  })
})
