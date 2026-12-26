import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * B175-01: fails when a migration adds a column named like email, phone,
 * address, name or ip without an entry in docs/legal/data-inventory.yaml,
 * and when an inventory entry points at a column that no migration creates.
 */
const ROOT = join(process.cwd(), "..", "..")
const MODULES = join(process.cwd(), "src", "modules")
const INVENTORY = join(ROOT, "docs", "legal", "data-inventory.yaml")

type Entry = Record<string, string>

export function parseInventory(text: string): Entry[] {
  const entries: Entry[] = []
  let cur: Entry | null = null
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+$/, "")
    if (!line.trim() || line.trim().startsWith("#")) continue
    const m = /^(- |  )([a-z_]+): ?(.*)$/.exec(line)
    if (!m) throw new Error(`unparseable inventory line: ${line}`)
    if (m[1] === "- ") {
      cur = {}
      entries.push(cur)
    }
    if (!cur) throw new Error(`inventory line outside a record: ${line}`)
    cur[m[2]] = m[3]
  }
  return entries
}

/** Personal-data-looking name: substring email/phone/address, or whole word name/ip. */
export function looksPersonal(column: string): boolean {
  if (/email|phone|address/.test(column)) return true
  return column.split("_").some((p) => p === "name" || p === "ip")
}

export function migrationColumns(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  const add = (t: string, c: string) => {
    if (!out.has(t)) out.set(t, new Set())
    out.get(t)!.add(c)
  }
  for (const mod of readdirSync(MODULES, { withFileTypes: true })) {
    if (!mod.isDirectory()) continue
    let files: string[] = []
    try {
      files = readdirSync(join(MODULES, mod.name, "migrations"))
    } catch {
      continue
    }
    for (const f of files.filter((x) => /^Migration.*\.ts$/.test(x))) {
      const sql = readFileSync(join(MODULES, mod.name, "migrations", f), "utf8")
      for (const m of sql.matchAll(
        /create table (?:if not exists )?"(\w+)" \(([\s\S]*?)\)(?:;|`)/gi
      )) {
        for (const c of m[2].matchAll(
          /"(\w+)" (?:text|jsonb|integer|boolean|timestamptz|numeric|real|int|bigint|varchar)/g
        )) {
          add(m[1], c[1])
        }
      }
      for (const m of sql.matchAll(
        /alter table (?:if exists )?"(\w+)" add column (?:if not exists )?"(\w+)"/gi
      )) {
        add(m[1], m[2])
      }
    }
  }
  return out
}

describe("personal data inventory (GDPR Art. 30)", () => {
  const entries = parseInventory(readFileSync(INVENTORY, "utf8"))
  const cols = migrationColumns()
  const key = (t: string, c: string) => `${t}.${c}`
  const listed = new Set(entries.map((e) => key(e.table, e.column)))

  it("finds the migration tables (scanner sanity)", () => {
    expect(cols.size).toBeGreaterThan(50)
    expect(cols.get("intake_contact")?.has("email")).toBe(true)
  })

  it("has an entry for every personal-looking migration column", () => {
    const missing: string[] = []
    for (const [t, set] of cols) {
      for (const c of set) {
        if (looksPersonal(c) && !listed.has(key(t, c))) missing.push(key(t, c))
      }
    }
    expect(missing).toEqual([])
  })

  it("has no entry for a migration column that does not exist", () => {
    const stale = entries
      .filter((e) => e.source === "migration")
      .filter((e) => !cols.get(e.table)?.has(e.column))
      .map((e) => key(e.table, e.column))
    expect(stale).toEqual([])
  })

  it("is complete: every entry states personal yes or no with the needed fields", () => {
    const bad: string[] = []
    for (const e of entries) {
      const id = key(e.table, e.column)
      if (!["migration", "medusa-core"].includes(e.source))
        bad.push(`${id}: source`)
      if (!e.data) bad.push(`${id}: data`)
      if (e.personal === "yes") {
        for (const f of ["purpose", "legal_basis", "retention", "recipients"]) {
          if (!e[f]) bad.push(`${id}: ${f}`)
        }
      } else if (e.personal === "no") {
        if (!e.reason) bad.push(`${id}: reason`)
      } else bad.push(`${id}: personal`)
    }
    expect(bad).toEqual([])
  })

  it("has no duplicate entries", () => {
    expect(listed.size).toBe(entries.length)
  })

  it("detects a new personal-looking column (self-test)", () => {
    for (const c of [
      "email",
      "billing_email",
      "phone_number",
      "address_1",
      "name",
      "ip",
      "client_ip",
      "ip_hash",
    ]) {
      expect(looksPersonal(c)).toBe(true)
    }
    for (const c of [
      "id",
      "ship_date",
      "recipient_ref",
      "description",
      "tip",
    ]) {
      expect(looksPersonal(c)).toBe(false)
    }
  })
})
