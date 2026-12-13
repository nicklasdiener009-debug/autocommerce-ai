import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { applyTestEnv, TEST_ENV } from "../helpers"
import {
  PRODUCT_VALIDATION_MODULE,
  type ProductValidationModuleService,
} from "../../src/modules/product-validation"
import { seedDemo } from "../../src/scripts/seed-demo"

/**
 * Generated store isolation sweep (B134-01, security). Nothing here is
 * hand-listed per area: the inputs are discovered at run time.
 *
 * 1. Tables: every public table with a `store_id` column
 *    (information_schema). For each, two rows of store A are generated
 *    from the column metadata (one keyed by A's sales channel, one by A's
 *    store profile id); values carry the marker `zqisoa`.
 * 2. Paths: every route.ts under src/api/admin/ac and src/api/store/ac.
 *    Admin GET (list, detail, CSV export, search) and every write method are
 *    called with store B's keys (query, body and path store params) and,
 *    for path ids, with store A's generated ids. Store routes are called
 *    with store B's publishable key.
 * 3. Assertions: no response under B's keys carries A's marker or A's
 *    store keys (an echoed path id is ignored); no write under B's keys
 *    answers 2xx for an A id; A's rows are byte-identical after the sweep
 *    (no mutation); after every scheduled job ran, no row of one store
 *    references a row of another store (jobs and subscribers write paths).
 *
 * A positive control repeats the reads with A's keys: a path is "covered"
 * when A's own data shows there. The summary (covered/uncovered paths,
 * unseeded tables) is written to $ISOLATION_SWEEP_OUT when set.
 * SIMULATED data only; no external call.
 */

applyTestEnv()
for (const k of Object.keys(process.env))
  if (/_RATE_LIMIT$/.test(k)) process.env[k] = "1000000"
for (const name of RATE_LIMIT_NAMES())
  process.env[name] = process.env[name] ?? "1000000"
jest.setTimeout(30 * 60 * 1000)

function RATE_LIMIT_NAMES(): string[] {
  const names = new Set<string>()
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (p.endsWith(".ts"))
        for (const m of readFileSync(p, "utf8").matchAll(
          /envInt\("([A-Z_]*RATE_LIMIT)"/g
        ))
          names.add(m[1])
    }
  }
  walk(join(__dirname, "../../src"))
  return [...names]
}

const MARK = "zqisoa"
const API_ROOT = join(__dirname, "../../src/api")

type Keys = { channel: string; store_id: string; profile: string; pk?: string }
type Route = { path: string; methods: string[] }
type Col = {
  column_name: string
  data_type: string
  udt_name: string
  is_nullable: "YES" | "NO"
  column_default: string | null
  character_maximum_length: number | null
}

/** Routes discovered from the file tree (generated, not listed). */
export function discoverRoutes(): Route[] {
  const out: Route[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (f === "__tests__") continue
      if (statSync(p).isDirectory()) walk(p)
      else if (f === "route.ts") {
        const src = readFileSync(p, "utf8")
        const methods = [
          ...src.matchAll(
            /export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE)\b/g
          ),
        ].map((m) => m[1])
        const path =
          "/" + relative(API_ROOT, d).split(sep).join("/").replace(/\/$/, "")
        if (/^\/(admin|store)\/ac(\/|$)/.test(path)) out.push({ path, methods })
      }
    }
  }
  walk(API_ROOT)
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

const STORE_HEADER = "x-ac-store-id"

/**
 * How a route takes its store: the path (stores/[id], store-registry/[id]),
 * the x-ac-store-id header, a store_id query/body, or none ("global":
 * owner-wide views by design, listed in the report, not asserted).
 */
function scopeOf(r: Route): "path" | "header" | "query" | "global" {
  if (STORE_PATH.test(r.path)) return "path"
  const dir = join(API_ROOT, r.path)
  const src = readFileSync(join(dir, "route.ts"), "utf8")
  if (/storeScope|STORE_HEADER|x-ac-store-id/.test(src)) return "header"
  if (/store_id|requireStore/.test(src)) return "query"
  // the family's shared query schema may carry store_id
  let d = dir
  while (d.length > API_ROOT.length) {
    try {
      const shared = readFileSync(join(d, "shared.ts"), "utf8")
      if (
        /storeScope\(|STORE_HEADER/.test(shared) &&
        /storeScope|Scope\(/.test(src)
      )
        return "header"
      if (/store_id/.test(shared)) return "query"
      break
    } catch {
      d = join(d, "..")
    }
  }
  return "global"
}

/** First path segment param that names the store (stores/[id], store-registry/[id]). */
const STORE_PATH = /^\/admin\/ac\/(stores|store-registry)\/\[id\]/

/**
 * Owner-wide admin reads that take no store key by design (IR-W2-139 L1). A
 * GET that `scopeOf` classes as global but is not listed here fails the
 * sweep, so a new route that forgot its store scope is never skipped
 * silently: give it a store scope, or add it here after review.
 */
const GLOBAL_READS = new Set([
  "/admin/ac/alerts",
  "/admin/ac/catalogue-import/runs",
  "/admin/ac/catalogue-import/runs/[id]",
  "/admin/ac/overview",
  "/admin/ac/research/candidates",
  "/admin/ac/research/candidates/[id]",
  "/admin/ac/research/reports",
  "/admin/ac/research/reports/[id]",
  "/admin/ac/store-registry",
  "/admin/ac/stores",
  "/admin/ac/suppliers",
  "/admin/ac/suppliers/[id]",
  "/admin/ac/suppliers/[id]/metrics",
  "/admin/ac/suppliers/[id]/runs",
  "/admin/ac/suppliers/match-candidates",
  "/admin/ac/suppliers/price-alerts",
  "/admin/ac/suppliers/products/[link_id]",
  "/admin/ac/suppliers/quality",
  "/admin/ac/suppliers/research-export",
  "/admin/ac/suppliers/runs/[run_id]",
  // B153-01: stock-mass-zero holds (B130-08) are per supplier feed; the
  // supplier_stock_hold table has no store_id (suppliers are owner-wide, like
  // the supplier reads above). Admin-only; the acknowledge POST needs an
  // existing admin user (awaited requireUser).
  "/admin/ac/suppliers/stock-holds",
])

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let container: MedusaContainer
    let pg: any
    let admin: Record<string, string>
    let A: Keys
    let B: Keys
    let second: Keys
    let third: Keys
    let validationRunId: string
    const aIds: { table: string; id: string }[] = []
    const unseeded: Record<string, string> = {}
    const findings: string[] = []
    const suspects: string[] = []
    const covered = new Set<string>()
    const globalRoutes = new Set<string>()
    const tablesSeen = new Set<string>()
    const statusA: Record<string, Set<number>> = {}
    const called = new Set<string>()
    let storeTables: string[] = []
    const extraOut: Record<string, unknown> = {}
    afterAll(() => writeOut(extraOut))

    const ok = { validateStatus: () => true }

    const spec = (name: string, market: "nl" | "de") => ({
      name,
      brand: `${name} brand`,
      niche: "isolation sweep",
      markets: [market],
      languages: [market === "nl" ? "nl-NL" : "de-DE"],
      currencies: ["eur"],
      storefront_url: "http://localhost:8000",
      policy_refs: {
        terms: "t-v1",
        privacy: "p-v1",
        returns: "r-v1",
        imprint: "i-v1",
      },
    })

    async function makeStore(name: string, market: "nl" | "de") {
      const res = await api.post(
        "/admin/ac/store-registry",
        { spec: spec(name, market) },
        { ...ok, headers: admin }
      )
      expect([res.status, res.data.code]).toEqual([201, undefined])
      const profile = res.data.profile
      const keys: Keys = {
        channel: profile.sales_channel_id,
        store_id: res.data.store.store_id,
        profile: profile.id,
      }
      if (profile.publishable_key_id) {
        const k = await container
          .resolve(Modules.API_KEY)
          .retrieveApiKey(profile.publishable_key_id)
        keys.pk = k.token
      }
      return keys
    }

    const q = async (sql: string, b: unknown[] = []) =>
      (await pg.raw(sql, b)).rows as any[]

    async function columns(table: string): Promise<Col[]> {
      return q(
        `select column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length
         from information_schema.columns where table_schema='public' and table_name=? order by ordinal_position`,
        [table]
      )
    }

    async function checks(table: string): Promise<string[]> {
      return (
        await q(
          `select pg_get_constraintdef(c.oid) as def from pg_constraint c
           join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace
           where n.nspname='public' and t.relname=? and c.contype='c'`,
          [table]
        )
      ).map((r) => r.def)
    }

    async function fks(table: string) {
      return q(
        `select a.attname as col, cf.relname as ref_table, af.attname as ref_col
         from pg_constraint c
         join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace
         join pg_class cf on cf.oid=c.confrelid
         cross join lateral unnest(c.conkey, c.confkey) as k(att, fatt)
         join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.att
         join pg_attribute af on af.attrelid=c.confrelid and af.attnum=k.fatt
         where c.contype='f' and n.nspname='public' and t.relname=?`,
        [table]
      ) as Promise<{ col: string; ref_table: string; ref_col: string }[]>
    }

    async function enumFirst(udt: string): Promise<string | undefined> {
      const r = await q(
        `select e.enumlabel from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname=? order by e.enumsortorder limit 1`,
        [udt]
      )
      return r[0]?.enumlabel
    }

    /** A value that satisfies the column type and its CHECK literals. */
    async function valueFor(
      table: string,
      c: Col,
      defs: string[],
      variant: string
    ): Promise<unknown> {
      const name = c.column_name
      const def = defs.find((d) => new RegExp(`\\b${name}\\b`).test(d))
      const literal = def?.match(/'([^']*)'::/)?.[1]
      if (literal !== undefined) return literal
      if (c.data_type === "USER-DEFINED") return enumFirst(c.udt_name)
      if (c.data_type === "ARRAY") return "{}"
      switch (c.udt_name) {
        case "int2":
        case "int4":
        case "int8":
        case "numeric":
        case "float4":
        case "float8":
          return 1
        case "bool":
          return false
        case "json":
        case "jsonb":
          // CampaignRow expects lists, even for an unsubmitted campaign.
          if (table === "marketing_campaign") {
            if (name === "budget_versions" || name === "attempts") return "[]"
            if (name === "creative_ids")
              return JSON.stringify([`${MARK}_${variant}_creative`])
          }
          return JSON.stringify({ [MARK]: `${MARK}_${variant}_${table}` })
        case "timestamptz":
        case "timestamp":
          return new Date().toISOString()
        case "date":
          return new Date().toISOString().slice(0, 10)
        case "uuid":
          return (await q("select gen_random_uuid() as u"))[0].u
      }
      if (/currency/.test(name)) return "eur"
      if (/country/.test(name)) return "NL"
      if (/email/.test(name)) return `${MARK}.${variant}@example.test`
      if (/locale|language/.test(name)) return "nl-NL"
      const v = `${MARK}_${variant}_${table}_${name}`
      return c.character_maximum_length
        ? v.slice(0, c.character_maximum_length)
        : v
    }

    /** Insert one generated row of `table` for store key `key`; returns its id. */
    async function seedRow(
      table: string,
      key: string,
      variant: string,
      parents: Record<string, Record<string, string>>
    ): Promise<string | undefined> {
      const cols = await columns(table)
      const defs = await checks(table)
      const refs = await fks(table)
      const row: Record<string, unknown> = {}
      for (const c of cols) {
        if (c.column_name === "store_id") {
          row.store_id = key
          continue
        }
        const fk = refs.find((r) => r.col === c.column_name)
        if (fk) {
          const own = parents[fk.ref_table]?.[variant]
          if (own) row[c.column_name] = own
          else if (c.is_nullable === "NO") {
            const [any] = await q(
              `select "${fk.ref_col}" as v from "${fk.ref_table}" limit 1`
            )
            if (!any) throw new Error(`no parent row in ${fk.ref_table}`)
            row[c.column_name] = any.v
          }
          continue
        }
        if (c.column_name === "id") {
          row.id = `${MARK}_${variant}_${table}`.slice(
            0,
            c.character_maximum_length ?? 200
          )
          continue
        }
        if (c.column_name === "deleted_at") continue
        if (c.is_nullable === "NO" && c.column_default === null)
          row[c.column_name] = await valueFor(table, c, defs, variant)
        else if (
          c.is_nullable === "YES" &&
          ["text", "varchar"].includes(c.udt_name) &&
          !/_id$/.test(c.column_name) &&
          !defs.some((d) => new RegExp(`\\b${c.column_name}\\b`).test(d))
        )
          // nullable free text carries the marker so a leak is visible
          row[c.column_name] = await valueFor(table, c, defs, variant)
      }
      const names = Object.keys(row)
      await q(
        `insert into "${table}" (${names.map((n) => `"${n}"`).join(",")}) values (${names
          .map(() => "?")
          .join(",")})`,
        names.map((n) => row[n] as any)
      )
      return row.id as string | undefined
    }

    async function seedStoreA() {
      storeTables = (
        await q(
          `select distinct table_name from information_schema.columns
           where table_schema='public' and column_name='store_id' order by 1`
        )
      ).map((r) => r.table_name)
      // parents first: repeat passes until nothing new seeds
      const parents: Record<string, Record<string, string>> = {}
      let pending = [...storeTables]
      for (let pass = 0; pass < 6 && pending.length; pass++) {
        const next: string[] = []
        for (const t of pending) {
          const refs = await fks(t)
          const waits = refs.some(
            (r) =>
              r.ref_table !== t &&
              storeTables.includes(r.ref_table) &&
              pending.includes(r.ref_table) &&
              !parents[r.ref_table]
          )
          if (waits && pass < 5) {
            next.push(t)
            continue
          }
          for (const [variant, key] of [
            ["c", A.channel],
            ["p", A.store_id],
          ] as const) {
            try {
              const id = await seedRow(t, key, variant, parents)
              if (id) {
                parents[t] = { ...(parents[t] ?? {}), [variant]: id }
                aIds.push({ table: t, id })
              }
            } catch (e: any) {
              unseeded[t] = String(e?.message ?? e)
                .replace(/\s+/g, " ")
                .slice(-220)
            }
          }
        }
        pending = next
      }
      // a real core order of A (orders carry the sales channel)
      const o: any = await container.resolve(Modules.ORDER).createOrders({
        currency_code: "eur",
        sales_channel_id: A.channel,
        email: `${MARK}.order@example.test`,
        items: [{ title: `${MARK} item`, quantity: 1, unit_price: 10 }],
      } as any)
      aIds.push({ table: "order", id: o.id })
    }

    async function snapshotA(): Promise<string> {
      const parts: string[] = []
      for (const t of storeTables) {
        const rows = await q(
          `select * from "${t}" where store_id = any(?) order by 1`,
          [[A.channel, A.store_id, A.profile]]
        )
        parts.push(`${t}:${JSON.stringify(rows)}`)
      }
      return parts.join("\n")
    }

    const aKeyStrings = () =>
      [A.channel, A.store_id, A.profile].filter((k) => k && k.length >= 6)

    /** A's data in a response body, ignoring ids echoed from the request path. */
    function leaks(body: unknown, echoed: string[]): boolean {
      let s = typeof body === "string" ? body : JSON.stringify(body ?? "")
      for (const e of echoed) s = s.split(e).join("")
      return (
        s.includes(MARK) ||
        aKeyStrings().some((k) => s.includes(k)) ||
        // A's row ids too, not only rows carrying the marker (IR-W2-139 L3)
        aIds.some((r) => r.id.length >= 10 && s.includes(r.id))
      )
    }

    function fill(
      path: string,
      keys: Keys,
      id: string,
      storeKey: "channel" | "store_id"
    ) {
      let p = path
      if (STORE_PATH.test(p))
        p = p.replace(
          "[id]",
          path.includes("/stores/") ? keys.store_id : keys[storeKey]
        )
      return p.replace("[action]", "approve").replace(/\[[a-z_]+\]/g, id)
    }

    beforeAll(async () => {
      container = getContainer()
      pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
      await seedDemo(container)
      const users = container.resolve(Modules.USER)
      const user = await users.createUsers({ email: "sweep@example.test" })
      admin = {
        authorization: `Bearer ${generateJwtToken(
          {
            actor_id: user.id,
            actor_type: "user",
            auth_identity_id: "authid_sweep",
            app_metadata: { user_id: user.id },
          },
          { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
        )}`,
      }
      A = await makeStore("Sweep A", "nl")
      // Both peers exercise the controls. SWEEP_OTHER selects which peer
      // also performs the full generated read and write sweep.
      second = await makeStore("Sweep B", "de")
      third = await makeStore("Sweep C", "nl")
      for (const key of ["channel", "store_id", "profile", "pk"] as const) {
        const ids = [A[key], second[key], third[key]]
        expect(ids.every(Boolean)).toBe(true)
        expect(new Set(ids).size).toBe(3)
      }
      B = process.env.SWEEP_OTHER === "third" ? third : second
      await seedStoreA()
      // Generated rows can fail schema checks. Require one real validation
      // run so a sweep of only missing ids cannot pass for this route.
      const validation = container.resolve<ProductValidationModuleService>(
        PRODUCT_VALIDATION_MODULE
      )
      const run = await validation.startRun({
        link_id: `${MARK}_link`,
        product_id: `${MARK}_product`,
        store_id: A.channel,
        rule_version: "validation-v1",
      })
      validationRunId = run.id
      aIds.push({ table: "validation_run", id: run.id })
    })

    it("seeds store A rows in every store_id table it can generate", async () => {
      expect(storeTables.length).toBeGreaterThan(10)
      const seededTables = new Set(aIds.map((r) => r.table))
      // most tables must seed, or the sweep proves little
      expect(seededTables.size).toBeGreaterThan(storeTables.length / 2)
    })

    it("shows a seeded campaign in its own attribution only", async () => {
      const read = (store: Keys) =>
        api.get("/admin/ac/marketing/attribution", {
          ...ok,
          headers: { ...admin, [STORE_HEADER]: store.channel },
        })
      const own = await read(A)
      expect(own.status).toBe(200)
      expect(own.data.attribution.campaigns).toContainEqual(
        expect.objectContaining({ campaign_id: `${MARK}_c_marketing_campaign` })
      )
      for (const peer of [second, third]) {
        const foreign = await read(peer)
        expect(foreign.status).toBe(200)
        expect(leaks(foreign.data, [])).toBe(false)
      }
    })

    it("serves a validation run to its store and hides it from both other stores", async () => {
      const read = (store: Keys) =>
        api.get(`/admin/ac/validation/runs/${validationRunId}`, {
          ...ok,
          headers: admin,
          params: { store_id: store.channel },
        })
      const own = await read(A)
      expect(own.status).toBe(200)
      expect(own.data.run).toMatchObject({
        id: validationRunId,
        store_id: A.channel,
      })
      for (const peer of [second, third]) {
        const foreign = await read(peer)
        expect([foreign.status, foreign.data]).toEqual([
          404,
          { code: "not_found", message: "validation run not found" },
        ])
      }
    })

    it("no admin read, list, export or search under store B's keys shows store A's data", async () => {
      const f0 = findings.length
      const routes = discoverRoutes().filter(
        (r) => r.path.startsWith("/admin/") && r.methods.includes("GET")
      )
      const ids = aIds.map((r) => r.id)
      for (const r of routes) {
        if (scopeOf(r) === "global") {
          globalRoutes.add(`GET ${r.path}`)
          if (!GLOBAL_READS.has(r.path))
            findings.push(
              `GET ${r.path} takes no store key and is not in GLOBAL_READS`
            )
          continue
        }
        const hasId = /\[[a-z_]+\]/.test(r.path.replace(STORE_PATH, ""))
        for (const storeKey of ["channel", "store_id"] as const) {
          const run = async (keys: Keys, id: string) => {
            const path = fill(r.path, keys, id, storeKey)
            const headers = { ...admin, [STORE_HEADER]: keys[storeKey] }
            const scoped = scopeOf(r) === "query"
            let res = await api.get(
              scoped
                ? `${path}?store_id=${encodeURIComponent(keys[storeKey])}`
                : path,
              { ...ok, headers }
            )
            // a route without a store_id query takes the header or the path
            if (
              scoped &&
              res.status === 400 &&
              /store_id/.test(JSON.stringify(res.data))
            )
              res = await api.get(path, { ...ok, headers })
            called.add(`GET ${r.path}`)
            return res
          }
          for (const id of hasId ? ids : ["none"]) {
            const resB = await run(B, id)
            if (leaks(resB.data, [id]))
              findings.push(
                `GET ${r.path} [B ${storeKey}] id=${id} status=${resB.status} shows A data`
              )
            if (!covered.has(`GET ${r.path}`)) {
              const resA = await run(A, id)
              const k = `GET ${r.path}`
              ;(statusA[k] ??= new Set()).add(resA.status)
              if (resA.status < 300 && leaks(resA.data, [id])) {
                covered.add(k)
                const body = JSON.stringify(resA.data ?? "")
                  .split(id)
                  .join("")
                for (const row of aIds)
                  if (
                    body.includes(`"${row.id}"`) ||
                    body.includes(`${row.id}_`)
                  )
                    tablesSeen.add(row.table)
              }
            }
          }
        }
      }
      expect(findings.slice(f0)).toEqual([])
    })

    it("no admin write under store B's keys changes or answers for store A's rows", async () => {
      const f0 = findings.length
      const s0 = suspects.length
      const before = await snapshotA()
      const routes = discoverRoutes().filter((r) =>
        r.path.startsWith("/admin/")
      )
      const ids = aIds.map((r) => r.id)
      for (const r of routes) {
        const hasId = /\[[a-z_]+\]/.test(r.path.replace(STORE_PATH, ""))
        for (const method of r.methods.filter((m) => m !== "GET")) {
          // creates without an id only prove B-scoped writes; covered by the snapshot
          for (const storeKey of ["channel", "store_id"] as const) {
            for (const id of hasId ? ids : ["none"]) {
              const path = fill(r.path, B, id, storeKey)
              const body = { store_id: B[storeKey] }
              const res = await (api as any).request({
                method,
                url:
                  scopeOf(r) === "query"
                    ? `${path}?store_id=${encodeURIComponent(B[storeKey])}`
                    : path,
                data: method === "DELETE" ? undefined : body,
                ...ok,
                headers: { ...admin, [STORE_HEADER]: B[storeKey] },
              })
              called.add(`${method} ${r.path}`)
              if (hasId && res.status >= 200 && res.status < 300)
                suspects.push(
                  `${method} ${r.path} [B ${storeKey}] id=${id} -> ${res.status}`
                )
              if (leaks(res.data, [id]))
                findings.push(
                  `${method} ${r.path} [B ${storeKey}] id=${id} status=${res.status} shows A data`
                )
            }
          }
        }
      }
      const after = await snapshotA()
      if (after !== before) {
        const b = before.split("\n")
        const a = after.split("\n")
        b.forEach((line, i) => {
          if (line !== a[i])
            findings.push(`store A rows changed in ${line.split(":")[0]}`)
        })
      }
      expect({
        findings: findings.slice(f0),
        suspects: suspects.slice(s0),
      }).toEqual({ findings: [], suspects: [] })
    })

    it("no store API call with store B's publishable key reads or acts on store A's data", async () => {
      expect(B.pk).toBeTruthy()
      const f0 = findings.length
      const s0 = suspects.length
      const before = await snapshotA()
      const routes = discoverRoutes().filter((r) =>
        r.path.startsWith("/store/")
      )
      const ids = aIds.map((r) => r.id)
      const orderIds = aIds.filter((r) => r.table === "order").map((r) => r.id)
      for (const r of routes) {
        for (const method of r.methods) {
          const hasId = /\[[a-z_]+\]/.test(r.path)
          for (const id of hasId ? ids : ["none"]) {
            const path = r.path.replace(/\[[a-z_]+\]/g, id)
            const body = {
              order_id: orderIds[0],
              order_ref: orderIds[0],
              email: `${MARK}.order@example.test`,
              store_id: A.channel,
            }
            const res = await (api as any).request({
              method,
              url: path,
              data: method === "GET" ? undefined : body,
              ...ok,
              headers: { "x-publishable-api-key": B.pk },
            })
            called.add(`${method} ${r.path}`)
            if (method !== "GET" && res.status >= 200 && res.status < 300)
              suspects.push(
                `${method} ${r.path} [B pk] id=${id} -> ${res.status}`
              )
            if (
              leaks(res.data, [
                id,
                `${MARK}.order@example.test`,
                // echoed from the request body, not read from A
                ...orderIds,
              ])
            )
              findings.push(
                `${method} ${r.path} [B pk] id=${id} status=${res.status} shows A data`
              )
          }
        }
      }
      expect(await snapshotA()).toBe(before)
      expect({
        findings: findings.slice(f0),
        suspects: suspects.slice(s0),
      }).toEqual({ findings: [], suspects: [] })
    })

    it("after every scheduled job ran, no row of one store references another store's row", async () => {
      const jobsDir = join(__dirname, "../../src/jobs")
      const ran: string[] = []
      for (const f of readdirSync(jobsDir).filter((f) => f.endsWith(".ts"))) {
        const mod = await import(join(jobsDir, f))
        if (typeof mod.default !== "function") continue
        try {
          await Promise.race([
            mod.default(container),
            new Promise((_, rej) =>
              setTimeout(() => rej(new Error("timeout")), 30000)
            ),
          ])
          ran.push(f)
        } catch (e: any) {
          ran.push(`${f} (error: ${String(e?.message ?? e).slice(0, 80)})`)
        }
      }
      // canonical store of every store key: channel and profile id map to the store
      const canon = new Map<string, string>()
      for (const [n, k] of [
        ["A", A],
        ["B", second],
        ["C", third],
      ] as const)
        for (const v of [k.channel, k.store_id, k.profile]) canon.set(v, n)
      const storeOf = (k: string) => canon.get(k) ?? k
      const owner = new Map<string, string>()
      const all: { t: string; row: any }[] = []
      for (const t of storeTables) {
        const hasId = (await columns(t)).some((c) => c.column_name === "id")
        const rows = await q(`select * from "${t}"`)
        for (const row of rows) {
          all.push({ t, row })
          if (hasId && row.store_id) owner.set(row.id, storeOf(row.store_id))
        }
      }
      const cross: string[] = []
      for (const { t, row } of all) {
        if (!row.store_id) continue
        for (const [c, v] of Object.entries(row)) {
          if (c === "id" || c === "store_id" || !c.endsWith("_id")) continue
          if (typeof v !== "string") continue
          const o = owner.get(v)
          if (o && o !== storeOf(row.store_id))
            cross.push(
              `${t}.${c}=${v} (row ${row.id} of ${storeOf(row.store_id)} -> ${o})`
            )
        }
      }
      extraOut.jobs = ran
      extraOut.cross = cross
      expect(cross).toEqual([])
    })

    function writeOut(extra: Record<string, unknown>) {
      const out = process.env.ISOLATION_SWEEP_OUT
      if (!out) return
      const routes = discoverRoutes()
      const reads = routes
        .filter(
          (r) => r.path.startsWith("/admin/") && r.methods.includes("GET")
        )
        .map((r) => `GET ${r.path}`)
      writeFileSync(
        out,
        JSON.stringify(
          {
            store_tables: storeTables,
            seeded_tables: [...new Set(aIds.map((r) => r.table))],
            unseeded,
            tables_not_shown_by_any_read: storeTables.filter(
              (t) => !tablesSeen.has(t)
            ),
            calls: called.size,
            global_reads: [...globalRoutes],
            reads_covered: reads.filter((r) => covered.has(r)),
            reads_uncovered: reads
              .filter((r) => !covered.has(r) && !globalRoutes.has(r))
              .map((r) => `${r} A-status=${[...(statusA[r] ?? [])].join("/")}`),
            findings,
            suspects,
            ...extra,
          },
          null,
          1
        )
      )
    }
  },
})
