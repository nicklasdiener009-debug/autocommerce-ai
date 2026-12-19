import {
  SECRET_REF,
  type AuthConfig,
  type SupplierConfig,
  type SupplierHealth,
  type SupplierStatus,
  type SyncDomain,
} from "../../lib/supplier/contract"
import {
  createSupplierSchema,
  crossFieldProblems,
  domainSchema,
  statusSchema,
  storedSupplierSchema,
  syncAttemptSchema,
  updateSupplierSchema,
} from "./schema"

/**
 * Pure registry rules (supplier-pipeline.md section 3), separate from the
 * Medusa service so they can be unit-tested without a database.
 */

export type RegistryErrorCode =
  "invalid" | "not_found" | "already_exists" | "invalid_transition"

export class SupplierRegistryError extends Error {
  constructor(
    readonly code: RegistryErrorCode,
    message: string,
    readonly issues: { path: string; message: string }[] = []
  ) {
    super(message)
    this.name = "SupplierRegistryError"
  }
}

type Issue = { path: PropertyKey[]; message: string }
const toIssues = (issues: readonly Issue[]) =>
  issues.map((i) => ({
    path: i.path.map(String).join("."),
    message: i.message,
  }))

function fail(issues: { path: string; message: string }[]): never {
  throw new SupplierRegistryError(
    "invalid",
    "supplier config is invalid",
    issues
  )
}

/** Validates a create request and returns the full record to store. */
export function prepareCreate(input: unknown): SupplierConfig {
  const parsed = createSupplierSchema.safeParse(input)
  if (!parsed.success) fail(toIssues(parsed.error.issues))
  const d = parsed.data
  const config: SupplierConfig = {
    ...d,
    external_account_ref: d.external_account_ref ?? null,
    return_info: d.return_info ?? null,
    status: "configured",
    health: "unknown",
    last_attempted_sync_at: {},
    last_successful_sync_at: {},
  }
  const problems = crossFieldProblems(config)
  if (problems.length) fail(problems)
  return config
}

/** Validates an update and returns the merged record (id never changes). */
export function prepareUpdate(
  existing: SupplierConfig,
  patch: unknown
): SupplierConfig {
  const parsed = updateSupplierSchema.safeParse(patch)
  if (!parsed.success) fail(toIssues(parsed.error.issues))
  const merged: SupplierConfig = {
    ...existing,
    ...parsed.data,
    id: existing.id,
  }
  if (parsed.data.external_account_ref === undefined) {
    merged.external_account_ref = existing.external_account_ref ?? null
  }
  const problems = crossFieldProblems(merged)
  if (problems.length) fail(problems)
  return merged
}

/** Who asks for a status change: operators (admin API/CLI) or the orchestrator. */
export type StatusActor = "operator" | "orchestrator"

/**
 * Allowed transitions. Operators activate, pause and disable; only the
 * orchestrator moves between `active` and `failing`. Nothing returns to
 * `configured`, and `configured` never runs until activated.
 */
const TRANSITIONS: Record<
  StatusActor,
  Partial<Record<SupplierStatus, SupplierStatus[]>>
> = {
  operator: {
    configured: ["active", "disabled"],
    active: ["paused", "disabled"],
    paused: ["active", "disabled"],
    failing: ["active", "paused", "disabled"],
    disabled: ["active"],
  },
  orchestrator: {
    active: ["failing"],
    failing: ["active"],
  },
}

export function checkTransition(
  from: SupplierStatus,
  to: unknown,
  actor: StatusActor
): SupplierStatus {
  const parsed = statusSchema.safeParse(to)
  if (!parsed.success) fail([{ path: "status", message: "unknown status" }])
  const target = parsed.data
  if (from === target) return target
  if (!(TRANSITIONS[actor][from] ?? []).includes(target)) {
    throw new SupplierRegistryError(
      "invalid_transition",
      `${actor} cannot change status from ${from} to ${target}`
    )
  }
  return target
}

/** Applies a sync attempt (written by the orchestrator, section 11). */
export function applySyncAttempt(
  existing: SupplierConfig,
  domain: unknown,
  attempt: unknown
): Pick<
  SupplierConfig,
  "last_attempted_sync_at" | "last_successful_sync_at" | "health"
> {
  const d = domainSchema.safeParse(domain)
  if (!d.success) fail([{ path: "domain", message: "unknown domain" }])
  const a = syncAttemptSchema.safeParse(attempt)
  if (!a.success) fail(toIssues(a.error.issues))
  const dom: SyncDomain = d.data
  const at = new Date(a.data.attempted_at).toISOString()
  const keepNewer = (prev: string | undefined) =>
    prev && new Date(prev).getTime() > new Date(at).getTime() ? prev : at
  return {
    last_attempted_sync_at: {
      ...existing.last_attempted_sync_at,
      [dom]: keepNewer(existing.last_attempted_sync_at[dom]),
    },
    last_successful_sync_at: a.data.succeeded
      ? {
          ...existing.last_successful_sync_at,
          [dom]: keepNewer(existing.last_successful_sync_at[dom]),
        }
      : existing.last_successful_sync_at,
    health: a.data.health as SupplierHealth,
  }
}

/** The `*_ref` names an auth config uses. */
export function secretRefs(auth: AuthConfig): string[] {
  switch (auth.method) {
    case "none":
      return []
    case "api_key_header":
    case "bearer":
      return [auth.secret_ref]
    case "basic":
      return [auth.username_ref, auth.secret_ref]
  }
}

/** Which secret refs are set in the environment: names and booleans only, never values. */
export function secretStatus(
  config: Pick<SupplierConfig, "auth">,
  env: Record<string, string | undefined> = process.env
): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const ref of secretRefs(config.auth)) {
    out[ref] =
      SECRET_REF.test(ref) && typeof env[ref] === "string" && env[ref] !== ""
  }
  return out
}

/** Columns of the stored row that belong to the config (strips Medusa columns). */
const STORED_KEYS = [
  "id",
  "name",
  "integration_type",
  "status",
  "external_account_ref",
  "feed",
  "auth",
  "markets",
  "currencies",
  "categories",
  "capabilities",
  "mapping",
  "rate_limit",
  "schedule",
  "return_info",
  "health",
  "last_attempted_sync_at",
  "last_successful_sync_at",
] as const

/** Row from the database → validated config. A corrupt row is an error, not a guess. */
export function fromRow(row: Record<string, unknown>): SupplierConfig {
  const picked: Record<string, unknown> = {}
  for (const k of STORED_KEYS) picked[k] = row[k]
  picked.external_account_ref = row.external_account_ref ?? null
  picked.return_info = row.return_info ?? null
  const parsed = storedSupplierSchema.safeParse(picked)
  if (!parsed.success) {
    throw new SupplierRegistryError(
      "invalid",
      `stored supplier ${String(row.id)} is invalid`,
      toIssues(parsed.error.issues)
    )
  }
  const config = parsed.data as SupplierConfig
  const toIso = (v: unknown) =>
    v instanceof Date ? v.toISOString() : typeof v === "string" ? v : undefined
  const created = toIso(row.created_at)
  const updated = toIso(row.updated_at)
  if (created) config.created_at = created
  if (updated) config.updated_at = updated
  return config
}

/** Config → row values for create/update. */
export function toRow(config: SupplierConfig): Record<string, unknown> {
  const row: Record<string, unknown> = {}
  for (const k of STORED_KEYS) row[k] = config[k as keyof SupplierConfig]
  return row
}
