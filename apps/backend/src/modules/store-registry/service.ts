import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import {
  StoreRegistryError,
  applyLocalisationChange,
  assertActivatable,
  assertPlainTransition,
  invalidRequest,
  isStoreStatus,
  localisationGate,
  parseSupplierRules,
  registrySpecKey,
  storeNotFound,
  storefrontConfigSchema,
  LOCALISATION_STATUSES,
  STORE_STATUSES,
  type LocalisationChange,
  type LocalisationGate,
  type LocalisationRow,
  type LocalisationStatus,
  type MarketSupplierRules,
  type PolicyRefs,
  type ProvisionSpec,
  type StoreStatus,
  type StorefrontConfig,
} from "../../lib/store-registry"
import LocalisationStatusModel from "./models/localisation-status"
import StoreRegistryEntry from "./models/store-registry-entry"
import StoreRegistryEvent from "./models/store-registry-event"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type RegistryActor = { type: "admin" | "system" | "agent"; id: string }

export type RegistryEntry = {
  id: string
  store_id: string
  sales_channel_id: string
  brand: string
  niche: string
  status: StoreStatus
  markets: string[]
  languages: string[]
  currencies: string[]
  policy_refs: PolicyRefs
  automation_policy_refs: string[]
  storefront_config: StorefrontConfig
  supplier_rules: MarketSupplierRules
  spec_key: string
  version: number
  status_changed_at: string
  created_at: string
  updated_at: string
}

export type LocalisationRecord = LocalisationRow & {
  id: string
  store_id: string
  updated_by_type: RegistryActor["type"]
  updated_by_id: string
  updated_at: string
}

/** The `allow` decision of `store.activate` that a caller obtained (app container). */
export type ActivationAllow = {
  decision: "allow"
  policy_version: string
  approval_id?: string
  reservation_id?: string
}

const ID = /^[A-Za-z0-9_-]{1,128}$/
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{1,300}$/
const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v)
const iso = (v: unknown) => new Date(v as string).toISOString()

const toEntry = (r: Record<string, any>): RegistryEntry => ({
  id: r.id,
  store_id: r.store_id,
  sales_channel_id: r.sales_channel_id,
  brand: r.brand,
  niche: r.niche,
  status: r.status,
  markets: json(r.markets),
  languages: json(r.languages),
  currencies: json(r.currencies),
  policy_refs: json(r.policy_refs),
  automation_policy_refs: json(r.automation_policy_refs),
  storefront_config: json(r.storefront_config),
  supplier_rules: json(r.supplier_rules),
  spec_key: r.spec_key,
  version: Number(r.version),
  status_changed_at: iso(r.status_changed_at),
  created_at: iso(r.created_at),
  updated_at: iso(r.updated_at),
})

const toLocalisation = (r: Record<string, any>): LocalisationRecord => ({
  id: r.id,
  store_id: r.store_id,
  product_id: r.product_id,
  locale: r.locale,
  status: r.status,
  content_hash: r.content_hash ?? null,
  updated_by_type: r.updated_by_type,
  updated_by_id: r.updated_by_id,
  updated_at: iso(r.updated_at),
})

const forbidden = async (..._a: unknown[]): Promise<never> => {
  throw new StoreRegistryError(
    "write_forbidden",
    403,
    "store registry records change only through the registry service methods"
  )
}

function requireId(v: unknown, what: string): string {
  if (typeof v !== "string" || !ID.test(v))
    throw invalidRequest(`${what} is invalid`)
  return v
}

function requireActor(a: RegistryActor | undefined): RegistryActor {
  if (
    !a ||
    !["admin", "system", "agent"].includes(a.type) ||
    typeof a.id !== "string" ||
    !a.id ||
    a.id.length > 200
  )
    throw invalidRequest("actor is invalid")
  return a
}

const requireAdmin = (a: RegistryActor | undefined) => {
  const actor = requireActor(a)
  if (actor.type !== "admin")
    throw new StoreRegistryError(
      "forbidden",
      403,
      "this needs a signed-in admin user"
    )
  return actor
}

const page = (p?: { limit?: number; offset?: number }) => ({
  limit: Math.min(Math.max(Math.trunc(p?.limit ?? 50), 1), 100),
  offset: Math.min(Math.max(Math.trunc(p?.offset ?? 0), 0), 1_000_000),
})

/**
 * store_registry module (commerce-operations.md 9.2): its own tables only.
 * Every read and write names one `store_id` and filters by it in SQL, so a
 * call scoped to store A never returns or changes store B's rows. The
 * generated writers are disabled; `active` is written only by `activate`,
 * which needs the `allow` decision of `store.activate` obtained by the
 * caller in the app container (module services cannot resolve governance).
 */
class StoreRegistryModuleService extends MedusaService({
  StoreRegistryEntry,
  StoreRegistryEvent,
  LocalisationStatus: LocalisationStatusModel,
}) {
  createStoreRegistryEntries = forbidden
  updateStoreRegistryEntries = forbidden
  deleteStoreRegistryEntries = forbidden
  softDeleteStoreRegistryEntries = forbidden
  restoreStoreRegistryEntries = forbidden
  createStoreRegistryEvents = forbidden
  updateStoreRegistryEvents = forbidden
  deleteStoreRegistryEvents = forbidden
  softDeleteStoreRegistryEvents = forbidden
  restoreStoreRegistryEvents = forbidden
  createLocalisationStatuses = forbidden
  updateLocalisationStatuses = forbidden
  deleteLocalisationStatuses = forbidden
  softDeleteLocalisationStatuses = forbidden
  restoreLocalisationStatuses = forbidden

  // ----- entries -------------------------------------------------------------

  /**
   * Creates the entry of a provisioned store in `draft` or `staging`.
   * Idempotent per store: a repeat with the same registry spec returns the
   * existing entry (`created: false`); another spec is 409 `store_exists`.
   */
  @InjectManager()
  async createEntry(
    input: {
      store_id: string
      sales_channel_id: string
      spec: ProvisionSpec
      actor: RegistryActor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entry: RegistryEntry; created: boolean }> {
    return this.createEntry_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async createEntry_(
    input: {
      store_id: string
      sales_channel_id: string
      spec: ProvisionSpec
      actor: RegistryActor
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entry: RegistryEntry; created: boolean }> {
    const store_id = requireId(input?.store_id, "store_id")
    const sales_channel_id = requireId(
      input.sales_channel_id,
      "sales_channel_id"
    )
    const actor = requireActor(input.actor)
    const s = input.spec
    if (s.initial_status !== "draft" && s.initial_status !== "staging")
      throw invalidRequest("initial_status must be draft or staging")
    const cfg = storefrontConfigSchema.parse(s.storefront)
    const key = registrySpecKey(s)
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = await sql.execute(
      `insert into "store_registry_entry" ("id", "store_id", "sales_channel_id", "brand", "niche", "status", "markets", "languages", "currencies", "policy_refs", "automation_policy_refs", "storefront_config", "supplier_rules", "spec_key", "version", "status_changed_at")
       values (?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, '{}'::jsonb, ?, 1, now())
       on conflict do nothing returning *`,
      [
        generateEntityId(undefined, "acsreg"),
        store_id,
        sales_channel_id,
        s.brand,
        s.niche,
        s.initial_status,
        JSON.stringify(s.markets),
        JSON.stringify(s.languages),
        JSON.stringify(s.currencies),
        JSON.stringify(s.policy_refs),
        JSON.stringify(s.automation_policy_refs),
        JSON.stringify(cfg),
        key,
      ]
    )
    if (rows[0]) {
      const entry = toEntry(rows[0])
      await this.event(sql, {
        store_id,
        kind: "created",
        to_status: entry.status,
        actor,
      })
      return { entry, created: true }
    }
    const existing = await this.find(sql, store_id)
    if (
      !existing ||
      existing.spec_key !== key ||
      existing.sales_channel_id !== sales_channel_id
    )
      throw new StoreRegistryError(
        "store_exists",
        409,
        "this store is already registered with other settings"
      )
    return { entry: existing, created: false }
  }

  /** The entry of a store, or 404 `store_not_found`. */
  @InjectManager()
  async getEntry(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RegistryEntry> {
    if (typeof store_id !== "string" || !ID.test(store_id))
      throw storeNotFound()
    const e = await this.find(sharedContext.manager as unknown as Sql, store_id)
    if (!e) throw storeNotFound()
    return e
  }

  @InjectManager()
  async findEntry(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RegistryEntry | null> {
    if (typeof store_id !== "string" || !ID.test(store_id)) return null
    return this.find(sharedContext.manager as unknown as Sql, store_id)
  }

  /** The entry whose store uses this sales channel (storefront and wave 1 key → store). */
  @InjectManager()
  async findEntryByChannel(
    sales_channel_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RegistryEntry | null> {
    if (typeof sales_channel_id !== "string" || !ID.test(sales_channel_id))
      return null
    const rows = await (sharedContext.manager as unknown as Sql).execute(
      `select * from "store_registry_entry" where "sales_channel_id" = ? and "deleted_at" is null`,
      [sales_channel_id]
    )
    return rows[0] ? toEntry(rows[0]) : null
  }

  /**
   * What an activation attempt under this key already did: `succeeded`,
   * `failed` (governance allowed it, the change did not happen and the
   * reservation was released), `other_store` (the key belongs to another
   * store) or null (never used).
   */
  @InjectManager()
  async activationAttempt(
    store_id: string,
    idempotency_key: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<"succeeded" | "failed" | "other_store" | null> {
    const [row] = await (sharedContext.manager as unknown as Sql).execute(
      `select "store_id", "kind" from "store_registry_event" where "idempotency_key" = ? and "deleted_at" is null`,
      [idempotency_key]
    )
    if (!row) return null
    if (row.store_id !== store_id) return "other_store"
    return row.kind === "activation_failed" ? "failed" : "succeeded"
  }

  /** Burns an activation key whose allowed change did not happen, so it is never reused. */
  @InjectManager()
  async recordActivationFailure(
    store_id: string,
    idempotency_key: string,
    actor: RegistryActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const who = requireActor(actor)
    if (
      typeof idempotency_key !== "string" ||
      !IDEMPOTENCY_KEY.test(idempotency_key)
    )
      throw invalidRequest("idempotency_key is invalid")
    await (sharedContext.manager as unknown as Sql).execute(
      `insert into "store_registry_event" ("id", "store_id", "kind", "actor_type", "actor_id", "idempotency_key")
       values (?, ?, 'activation_failed', ?, ?, ?) on conflict do nothing`,
      [
        generateEntityId(undefined, "acsrev"),
        store_id,
        who.type,
        who.id,
        idempotency_key,
      ]
    )
  }

  @InjectManager()
  async listEntries(
    filter: { status?: StoreStatus; limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entries: RegistryEntry[]; count: number }> {
    if (filter.status !== undefined && !isStoreStatus(filter.status))
      throw invalidRequest("status is invalid")
    const { limit, offset } = page(filter)
    const sql = sharedContext.manager as unknown as Sql
    const where = filter.status ? `and "status" = ?` : ""
    const params = filter.status ? [filter.status] : []
    const rows = await sql.execute(
      `select * from "store_registry_entry" where "deleted_at" is null ${where} order by "created_at" asc, "id" asc limit ? offset ?`,
      [...params, limit, offset]
    )
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "store_registry_entry" where "deleted_at" is null ${where}`,
      params
    )
    return { entries: rows.map(toEntry), count: Number(count) }
  }

  /**
   * A status change that needs no governance (table in
   * `src/lib/store-registry/status.ts`); admin users only. With
   * `expected_version` a stale caller gets 409 `version_conflict`.
   */
  @InjectManager()
  async changeStatus(
    store_id: string,
    to: StoreStatus,
    actor: RegistryActor,
    expected_version?: number,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RegistryEntry> {
    return this.changeStatus_(
      store_id,
      to,
      actor,
      expected_version,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async changeStatus_(
    store_id: string,
    to: StoreStatus,
    actor: RegistryActor,
    expected_version: number | undefined,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RegistryEntry> {
    const who = requireAdmin(actor)
    if (!isStoreStatus(to)) throw invalidRequest("status is invalid")
    const sql = sharedContext.transactionManager as unknown as Sql
    const current = await this.lock(sql, store_id, expected_version)
    assertPlainTransition(current.status, to)
    const entry = await this.writeStatus(sql, store_id, to)
    await this.event(sql, {
      store_id,
      kind: "status_changed",
      from_status: current.status,
      to_status: to,
      actor: who,
    })
    return entry
  }

  /**
   * Activation (first time from `staging`, recovery from `paused`). Needs the
   * `allow` decision of `store.activate` for this store. Idempotent per
   * `idempotency_key`: a repeat returns the entry and changes nothing.
   */
  @InjectManager()
  async activate(
    store_id: string,
    input: {
      actor: RegistryActor
      authorization: ActivationAllow
      idempotency_key: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entry: RegistryEntry; changed: boolean }> {
    return this.activate_(store_id, input, sharedContext)
  }

  @InjectTransactionManager()
  protected async activate_(
    store_id: string,
    input: {
      actor: RegistryActor
      authorization: ActivationAllow
      idempotency_key: string
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ entry: RegistryEntry; changed: boolean }> {
    const who = requireAdmin(input?.actor)
    const auth = input.authorization
    if (
      !auth ||
      auth.decision !== "allow" ||
      typeof auth.policy_version !== "string" ||
      !auth.policy_version
    )
      throw new StoreRegistryError(
        "governance_denied",
        403,
        "activation needs an allow decision of store.activate"
      )
    const key = input.idempotency_key
    if (typeof key !== "string" || !IDEMPOTENCY_KEY.test(key))
      throw invalidRequest("idempotency_key is invalid")
    const sql = sharedContext.transactionManager as unknown as Sql
    const current = await this.lock(sql, store_id)
    const [done] = await sql.execute(
      `select "store_id", "kind" from "store_registry_event" where "idempotency_key" = ? and "deleted_at" is null`,
      [key]
    )
    if (done) {
      if (
        done.store_id !== store_id ||
        done.kind === "activation_failed" ||
        current.status !== "active"
      )
        throw new StoreRegistryError(
          "idempotency_key_reused",
          409,
          "this idempotency key belongs to another change"
        )
      return { entry: current, changed: false }
    }
    assertActivatable(current.status)
    const entry = await this.writeStatus(sql, store_id, "active")
    await this.event(sql, {
      store_id,
      kind: "status_changed",
      from_status: current.status,
      to_status: "active",
      actor: who,
      policy_version: auth.policy_version,
      approval_id: auth.approval_id ?? null,
      reservation_id: auth.reservation_id ?? null,
      idempotency_key: key,
    })
    return { entry, changed: true }
  }

  /** Replaces the storefront configuration (theme tokens, legal page refs); admin users only. */
  @InjectManager()
  async setStorefrontConfig(
    store_id: string,
    config: unknown,
    actor: RegistryActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RegistryEntry> {
    return this.setJson_(
      store_id,
      "storefront_config",
      config,
      actor,
      sharedContext
    )
  }

  /** Replaces the per-market supplier rules of a store; admin users only. */
  @InjectManager()
  async setSupplierRules(
    store_id: string,
    rules: unknown,
    actor: RegistryActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RegistryEntry> {
    return this.setJson_(
      store_id,
      "supplier_rules",
      rules,
      actor,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async setJson_(
    store_id: string,
    column: "storefront_config" | "supplier_rules",
    value: unknown,
    actor: RegistryActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RegistryEntry> {
    const who = requireAdmin(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const current = await this.lock(sql, store_id)
    const clean =
      column === "storefront_config"
        ? this.checkConfig(value)
        : this.checkRules(value, current.markets)
    const rows = await sql.execute(
      `update "store_registry_entry" set "${column}" = ?::jsonb, "version" = "version" + 1, "updated_at" = now()
       where "store_id" = ? and "deleted_at" is null returning *`,
      [JSON.stringify(clean), store_id]
    )
    await this.event(sql, {
      store_id,
      kind:
        column === "storefront_config"
          ? "config_changed"
          : "supplier_rules_changed",
      actor: who,
    })
    return toEntry(rows[0])
  }

  /** History of one store, newest first. */
  @InjectManager()
  async listEvents(
    store_id: string,
    p: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Record<string, unknown>[]> {
    const sql = sharedContext.manager as unknown as Sql
    await this.getEntry(store_id, sharedContext)
    const { limit, offset } = page(p)
    const rows = await sql.execute(
      `select "id", "store_id", "kind", "from_status", "to_status", "actor_type", "actor_id", "policy_version", "approval_id", "reservation_id", "created_at"
       from "store_registry_event" where "store_id" = ? and "deleted_at" is null order by "created_at" desc, "id" desc limit ? offset ?`,
      [store_id, limit, offset]
    )
    return rows.map((r) => ({ ...r, created_at: iso(r.created_at) }))
  }

  // ----- localisation ----------------------------------------------------------

  /**
   * Sets one locale's status for a product in a store. The locale must be a
   * language of the store. `reviewed` needs an admin user and the hash of
   * the current draft (see `applyLocalisationChange`).
   */
  @InjectManager()
  async setLocalisation(
    store_id: string,
    input: { product_id: string; locale: string } & LocalisationChange,
    actor: RegistryActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LocalisationRecord> {
    return this.setLocalisation_(store_id, input, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async setLocalisation_(
    store_id: string,
    input: { product_id: string; locale: string } & LocalisationChange,
    actor: RegistryActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LocalisationRecord> {
    const who = requireActor(actor)
    const product_id = requireId(input?.product_id, "product_id")
    if (!(LOCALISATION_STATUSES as readonly unknown[]).includes(input.status))
      throw invalidRequest("status is invalid")
    const sql = sharedContext.transactionManager as unknown as Sql
    const entry = await this.lock(sql, store_id)
    if (!entry.languages.includes(input.locale))
      throw new StoreRegistryError(
        "locale_not_in_store",
        409,
        "this locale is not a language of the store"
      )
    const [row] = await sql.execute(
      `select * from "localisation_status" where "store_id" = ? and "product_id" = ? and "locale" = ? and "deleted_at" is null for update`,
      [store_id, product_id, input.locale]
    )
    const current = row ? toLocalisation(row) : null
    const next = applyLocalisationChange(
      current,
      { status: input.status, content_hash: input.content_hash },
      who
    )
    const rows = current
      ? await sql.execute(
          `update "localisation_status" set "status" = ?, "content_hash" = ?, "updated_by_type" = ?, "updated_by_id" = ?, "updated_at" = now()
           where "id" = ? and "store_id" = ? returning *`,
          [
            next.status,
            next.content_hash,
            who.type,
            who.id,
            current.id,
            store_id,
          ]
        )
      : await sql.execute(
          `insert into "localisation_status" ("id", "store_id", "product_id", "locale", "status", "content_hash", "updated_by_type", "updated_by_id")
           values (?, ?, ?, ?, ?, ?, ?, ?) returning *`,
          [
            generateEntityId(undefined, "acloc"),
            store_id,
            product_id,
            input.locale,
            next.status,
            next.content_hash,
            who.type,
            who.id,
          ]
        )
    return toLocalisation(rows[0])
  }

  @InjectManager()
  async listLocalisation(
    store_id: string,
    filter: {
      product_id?: string
      locale?: string
      status?: LocalisationStatus
      limit?: number
      offset?: number
    } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ localisation: LocalisationRecord[]; count: number }> {
    const sql = sharedContext.manager as unknown as Sql
    await this.getEntry(store_id, sharedContext)
    const where: string[] = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [store_id]
    if (filter.product_id !== undefined) {
      where.push(`"product_id" = ?`)
      params.push(requireId(filter.product_id, "product_id"))
    }
    if (filter.locale !== undefined) {
      where.push(`"locale" = ?`)
      params.push(String(filter.locale))
    }
    if (filter.status !== undefined) {
      if (
        !(LOCALISATION_STATUSES as readonly unknown[]).includes(filter.status)
      )
        throw invalidRequest("status is invalid")
      where.push(`"status" = ?`)
      params.push(filter.status)
    }
    const { limit, offset } = page(filter)
    const rows = await sql.execute(
      `select * from "localisation_status" where ${where.join(" and ")} order by "product_id" asc, "locale" asc limit ? offset ?`,
      [...params, limit, offset]
    )
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "localisation_status" where ${where.join(" and ")}`,
      params
    )
    return { localisation: rows.map(toLocalisation), count: Number(count) }
  }

  /** Whether a product's text may be published in a store (every store language reviewed). */
  @InjectManager()
  async localisationGate(
    store_id: string,
    product_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LocalisationGate> {
    const entry = await this.getEntry(store_id, sharedContext)
    const { localisation } = await this.listLocalisation(
      store_id,
      { product_id: requireId(product_id, "product_id"), limit: 100 },
      sharedContext
    )
    return localisationGate(localisation, entry.languages)
  }

  // ----- helpers -------------------------------------------------------------

  private async find(
    sql: Sql,
    store_id: string
  ): Promise<RegistryEntry | null> {
    const rows = await sql.execute(
      `select * from "store_registry_entry" where "store_id" = ? and "deleted_at" is null`,
      [store_id]
    )
    return rows[0] ? toEntry(rows[0]) : null
  }

  /** Locks the entry row for this transaction; 404 unknown, 409 stale version. */
  private async lock(
    sql: Sql,
    store_id: string,
    expected_version?: number
  ): Promise<RegistryEntry> {
    if (typeof store_id !== "string" || !ID.test(store_id))
      throw storeNotFound()
    const rows = await sql.execute(
      `select * from "store_registry_entry" where "store_id" = ? and "deleted_at" is null for update`,
      [store_id]
    )
    if (!rows[0]) throw storeNotFound()
    const e = toEntry(rows[0])
    if (expected_version !== undefined && e.version !== expected_version)
      throw new StoreRegistryError(
        "version_conflict",
        409,
        "the store changed since it was read"
      )
    return e
  }

  private async writeStatus(
    sql: Sql,
    store_id: string,
    to: StoreStatus
  ): Promise<RegistryEntry> {
    const rows = await sql.execute(
      `update "store_registry_entry" set "status" = ?, "version" = "version" + 1, "status_changed_at" = now(), "updated_at" = now()
       where "store_id" = ? and "deleted_at" is null returning *`,
      [to, store_id]
    )
    return toEntry(rows[0])
  }

  private async event(
    sql: Sql,
    e: {
      store_id: string
      kind:
        | "created"
        | "status_changed"
        | "config_changed"
        | "supplier_rules_changed"
        | "activation_failed"
      from_status?: string | null
      to_status?: string | null
      actor: RegistryActor
      policy_version?: string | null
      approval_id?: string | null
      reservation_id?: string | null
      idempotency_key?: string | null
    }
  ) {
    await sql.execute(
      `insert into "store_registry_event" ("id", "store_id", "kind", "from_status", "to_status", "actor_type", "actor_id", "policy_version", "approval_id", "reservation_id", "idempotency_key")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        generateEntityId(undefined, "acsrev"),
        e.store_id,
        e.kind,
        e.from_status ?? null,
        e.to_status ?? null,
        e.actor.type,
        e.actor.id,
        e.policy_version ?? null,
        e.approval_id ?? null,
        e.reservation_id ?? null,
        e.idempotency_key ?? null,
      ]
    )
  }

  private checkConfig(value: unknown): StorefrontConfig {
    const r = storefrontConfigSchema.safeParse(value)
    if (!r.success) {
      const i = r.error.issues[0]
      throw invalidRequest(
        `${i.path.join(".") || "config"}: ${i.message}`.slice(0, 300)
      )
    }
    return r.data
  }

  private checkRules(value: unknown, markets: string[]): MarketSupplierRules {
    return parseSupplierRules(value, markets)
  }
}

export { STORE_STATUSES }
export default StoreRegistryModuleService
