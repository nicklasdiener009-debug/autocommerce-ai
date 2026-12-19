import { readdirSync, readFileSync, statSync } from "fs"
import { join } from "path"
import de from "../../i18n/json/de.json"
import en from "../../i18n/json/en.json"
import nl from "../../i18n/json/nl.json"
import { CC_PAGE_KEYS } from "../ac-pages"

type Tree = { [k: string]: string | Tree }

function flatten(t: Tree, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(t)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (typeof v === "string") out[key] = v
    else Object.assign(out, flatten(v, key))
  }
  return out
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".tsx") ? [p] : []
  })
}

const E = flatten(en as Tree)
const N = flatten(nl as Tree)
const D = flatten(de as Tree)
const vars = (s: string) =>
  (s.match(/\{\{\s*\w+\s*\}\}/g) ?? []).map((v) => v.replace(/\s/g, "")).sort()

describe("control centre strings (nl, de, en)", () => {
  it("every language has the same keys, all under acControl", () => {
    expect(Object.keys(N).sort()).toEqual(Object.keys(E).sort())
    expect(Object.keys(D).sort()).toEqual(Object.keys(E).sort())
    for (const k of Object.keys(E))
      expect(k.startsWith("acControl.")).toBe(true)
  })

  it("no empty strings and the same interpolation variables", () => {
    for (const k of Object.keys(E)) {
      for (const t of [E, N, D]) expect(t[k].trim().length).toBeGreaterThan(0)
      expect(vars(N[k])).toEqual(vars(E[k]))
      expect(vars(D[k])).toEqual(vars(E[k]))
    }
  })

  it("nl and de are translated, not copied from en (allowlist = same word in the language)", () => {
    const same = new Set([
      "acControl.pages.marketing",
      "acControl.filters.status",
      "acControl.common.id",
      "acControl.common.label",
      "acControl.overview.ownerOverview.openDetails",
      "acControl.budgets.categories.ai",
      "acControl.pauses.scopes.agent",
      "acControl.finance.code",
      "acControl.enums.open",
      "acControl.selfService.status",
      "acControl.pricing.variant",
      "acControl.launch.live",
      "acControl.overview.budgets",
      "acControl.budgets.limit",
    ])
    for (const [lang, t] of [
      ["nl", N],
      ["de", D],
    ] as const) {
      const copied = Object.keys(E).filter((k) => t[k] === E[k] && !same.has(k))
      expect({ lang, copied }).toEqual({ lang, copied: [] })
    }
  })

  it("every literal key used in the pages exists", () => {
    const root = join(__dirname, "../../routes/control-centre")
    const used = new Set<string>()
    for (const f of files(root)) {
      for (const m of readFileSync(f, "utf8").matchAll(
        /t\(\s*"(acControl\.[A-Za-z0-9_.]+)"/g
      ))
        used.add(m[1])
    }
    expect(used.size).toBeGreaterThan(100)
    const missing = [...used].filter((k) => !(k in E))
    expect(missing).toEqual([])
  })

  it("dynamic key families are complete", () => {
    for (const p of CC_PAGE_KEYS) {
      expect(E[`acControl.pages.${p}`]).toBeDefined()
      expect(E[`acControl.intro.${p}`]).toBeDefined()
    }
    for (const l of [
      "actual",
      "estimated",
      "pending",
      "incomplete",
      "simulated",
      "unknown",
    ])
      expect(E[`acControl.labels.${l}`]).toBeDefined()
    for (const s of [
      "global",
      "store",
      "agent",
      "action_category",
      "supplier_orders",
      "advertising",
      "price_changes",
      "publication",
      "customer_messages",
    ]) {
      expect(E[`acControl.pauses.scopes.${s}`]).toBeDefined()
    }
    for (const c of ["read", "controlled", "restricted"])
      expect(E[`acControl.pauses.categories.${c}`]).toBeDefined()
    for (const s of ["over", "at_limit", "within", "no_limit"])
      expect(E[`acControl.budgets.states.${s}`]).toBeDefined()
    for (const c of [
      "ai",
      "advertising",
      "supplier_purchase",
      "refund",
      "infrastructure",
      "other",
    ])
      expect(E[`acControl.budgets.categories.${c}`]).toBeDefined()
    for (const n of [
      "investigated",
      "fixed_upstream",
      "corrected_in_ledger",
      "duplicate",
      "false_positive",
      "accepted_risk",
      "waiting_on_supplier",
      "waiting_on_customer",
      "needs_owner_decision",
    ]) {
      expect(E[`acControl.exceptions.noteCodes.${n}`]).toBeDefined()
    }
    expect(E["acControl.sidebar"]).toBeDefined()
  })

  it("SIMULATED is always spelled out (contract 1.3)", () => {
    expect(E["acControl.labels.simulated"]).toBe("SIMULATED")
  })
})
