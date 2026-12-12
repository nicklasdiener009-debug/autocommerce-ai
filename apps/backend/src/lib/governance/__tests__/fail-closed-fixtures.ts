import fc from "fast-check"
import GovernanceModuleService from "../../../modules/governance/service"
import type { AcEnvironment } from "../../ops/governance-port"

/**
 * Shared fixtures of the B33 / AG-015-09 fail-closed property specs (policy,
 * governance service, governed effects). Not a spec itself.
 *
 * `fakeGovernance` is the REAL `GovernanceModuleService` running on a scripted
 * in-memory transaction (no Postgres): reads answer from a fixed world, and
 * writes are buffered and only count as committed when the transaction
 * callback returns, as the real `baseRepository_.transaction` commits only
 * then. The open world (`OPEN`) allows each of the four actions with an owner
 * decision on file, full autonomy and a budget, so a deny in a property comes
 * from the one broken input.
 */

export const ACTIONS = [
  "price.apply",
  "refund.execute",
  "supplier_order.submit",
  "publication.publish",
] as const
export type Action = (typeof ACTIONS)[number]
export const FINANCIAL = new Set<Action>([
  "refund.execute",
  "supplier_order.submit",
])
export const ENV_NAMES = ["development", "test", "staging", "production"]

export type World = {
  /** budget_account rows returned for the financial reservation. */
  accounts: number
  /** Whether each account has a limit row. */
  limits: boolean
  /** Index of the query that throws (null: none). */
  throwAt: number | null
  error: unknown
}

export const OPEN: World = {
  accounts: 1,
  limits: true,
  throwAt: null,
  error: null,
}

function settingRow(action: Action) {
  return {
    id: "gaut_open",
    action,
    agent_id: null,
    store_id: null,
    market: null,
    supplier_id: null,
    risk: null,
    level: 5,
    max_amount_minor: FINANCIAL.has(action) ? "1000000000" : null,
    currency: FINANCIAL.has(action) ? "eur" : null,
    decision_ref: "D-B33",
    set_by: "user_admin",
    set_at: "2026-12-01T00:00:00Z",
  }
}

function fakeDb(action: Action, w: World) {
  const state = { calls: 0, committed: [] as string[], rolledBack: 0 }
  const execute = async (q: string, pending: string[]) => {
    const n = state.calls++
    if (w.throwAt === n) throw w.error
    const text = q.trim()
    if (/^(insert|update|delete)\b/i.test(text)) {
      pending.push(text.split(/\s+/).slice(0, 3).join(" "))
      return /returning/i.test(text) ? [{ id: "row_1" }] : []
    }
    if (text.includes("pg_advisory_xact_lock")) return []
    if (text.includes('"pause_switch_event"')) return []
    if (text.includes('"autonomy_setting"')) return [settingRow(action)]
    if (text.includes('"authorization_decision"')) return []
    if (text.includes('"action_approval"')) return []
    if (text.includes('sum("amount_minor")')) return [{ total: "0" }]
    if (text.includes('"budget_limit"'))
      return w.limits ? [{ limit_minor: "1000000000" }] : []
    if (text.includes('"budget_account"'))
      return Array.from({ length: w.accounts }, (_, i) => ({
        id: `gbac_${i}`,
        store_id: i === 0 ? null : "store_a",
        period: "total",
        period_start: "2026-01-01T00:00:00Z",
        category: "x",
        mode: "real",
        currency: "eur",
      }))
    throw new Error(`unscripted query: ${text.slice(0, 80)}`)
  }
  const baseRepository = {
    getFreshManager: () => ({}),
    async transaction(fn: (tm: unknown) => Promise<unknown>) {
      const pending: string[] = []
      try {
        const out = await fn({ execute: (q: string) => execute(q, pending) })
        state.committed.push(...pending)
        return out
      } catch (e) {
        state.rolledBack++
        throw e
      }
    },
  }
  return { state, baseRepository }
}

export function fakeGovernance(
  action: Action,
  w: World,
  /** "from_process_env" leaves the option unset, so AC_ENVIRONMENT is read. */
  environment: AcEnvironment | "from_process_env" = "production"
) {
  const db = fakeDb(action, w)
  const svc = Object.create(GovernanceModuleService.prototype) as any
  svc.baseRepository_ = db.baseRepository
  svc.options_ = {
    environment: environment === "from_process_env" ? undefined : environment,
    pause_cache_ms: 0,
    agent_actions: {},
  }
  svc.logger_ = null
  svc.pauseCache_ = null
  return { svc: svc as GovernanceModuleService, state: db.state }
}

/** Settles a promise without letting a rejection escape. */
export async function settle<T>(
  p: Promise<T>
): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  try {
    return { ok: true, value: await p }
  } catch (error) {
    return { ok: false, error }
  }
}

export const badActorShape: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant({}),
  fc.string(),
  fc.integer(),
  fc.array(fc.anything(), { maxLength: 2 }),
  fc.record({
    type: fc
      .string({ maxLength: 12 })
      .filter((t) => !["admin", "system", "agent"].includes(t)),
    id: fc.constant("user_admin"),
  }),
  fc.record({
    type: fc.constantFrom("admin", "system", "agent"),
    id: fc.oneof(
      fc.constant(""),
      fc.constant(undefined),
      fc.constant(null),
      fc.integer(),
      fc.object({ maxDepth: 1 })
    ),
  }),
  fc.record({ type: fc.constantFrom("admin", "system", "agent") }),
  fc.record({ id: fc.string({ minLength: 1 }) })
)

/**
 * Adds ids outside the governance id alphabet (`ID` in rules.ts) or longer
 * than 128 characters. Only the service checks the alphabet (`prepare`);
 * the pure policy checks the shape alone.
 */
export const badActor: fc.Arbitrary<unknown> = fc.oneof(
  badActorShape,
  fc.record({
    type: fc.constantFrom("admin", "system", "agent"),
    id: fc.oneof(
      fc.constantFrom("user admin", "user\nadmin", "a".repeat(129), "ü"),
      fc
        .string({ minLength: 1 })
        .filter((s) => !/^[A-Za-z0-9_.:-]{1,128}$/.test(s))
    ),
  })
)

export const unknownEnv = fc
  .oneof(
    fc.string(),
    fc.constantFrom(
      "prod",
      "Production",
      "PRODUCTION",
      " production",
      "production ",
      "staging\n",
      "dev",
      "Test",
      "live",
      "misconfigured",
      "production,staging"
    ),
    fc
      .constantFrom(...ENV_NAMES)
      .chain((n) =>
        fc.tuple(fc.string(), fc.string()).map(([a, b]) => `${a}${n}${b}`)
      )
  )
  .filter((v) => v !== "" && !ENV_NAMES.includes(v))

/** Thrown values of any shape, not only Error. */
export const thrown: fc.Arbitrary<unknown> = fc.oneof(
  fc.string().map((m) => new Error(m)),
  fc.constant(Object.assign(new Error("deadlock"), { code: "40P01" })),
  fc.anything()
)
