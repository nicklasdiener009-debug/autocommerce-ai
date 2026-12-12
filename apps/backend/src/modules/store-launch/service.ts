import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import type {
  LaunchPackage as LaunchPackageView,
  PublicationEvent as PublicationEventView,
  PublicationKind,
  PublicationStatus,
  StoreProfile as StoreProfileView,
} from "../../lib/launch/types"
import type { Market } from "../../lib/validation/types"
import {
  StoreLaunchError,
  invalidRequest,
  storeNotFound,
  writeForbidden,
} from "./errors"
import LaunchPackage from "./models/launch-package"
import PublicationEvent from "./models/publication-event"
import StoreProfile from "./models/store-profile"
import { isId, requireId } from "./rules"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

/** The parts of Medusa's `auth_context` the switch needs. */
export type AuthContextLike =
  { actor_type?: string; actor_id?: string } | null | undefined

export type NewStoreProfile = {
  sales_channel_id: string
  publishable_key_id: string
  price_list_id: string
  market: Market
  locales: string[]
  storefront_url: string
}

/** Local until the lead adds these two fields to lib/launch/types.ts. */
export type StoreProfileAudited = StoreProfileView & {
  publication_enabled_by: string | null
  publication_enabled_at: string | null
}

const toProfile = (r: Record<string, any>): StoreProfileAudited => ({
  id: r.id,
  sales_channel_id: r.sales_channel_id,
  publishable_key_id: r.publishable_key_id,
  price_list_id: r.price_list_id,
  market: r.market,
  currency: r.currency,
  locales: typeof r.locales === "string" ? JSON.parse(r.locales) : r.locales,
  storefront_url: r.storefront_url,
  publication_enabled: Boolean(r.publication_enabled),
  restart_required: Boolean(r.restart_required),
  measurement_cart_counts_enabled: Boolean(r.measurement_cart_counts_enabled),
  publication_enabled_by: r.publication_enabled_by ?? null,
  publication_enabled_at: r.publication_enabled_at
    ? new Date(r.publication_enabled_at).toISOString()
    : null,
  created_at: new Date(r.created_at).toISOString(),
})

const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v)
const iso = (v: unknown) => new Date(v as string).toISOString()

const toPackage = (r: Record<string, any>): LaunchPackageView => ({
  id: r.id,
  link_id: r.link_id,
  product_id: r.product_id,
  store_id: r.store_id,
  validation_run_id: r.validation_run_id,
  prices: json(r.prices),
  catalogue_hash: r.catalogue_hash,
  readiness: json(r.readiness),
  evidence_hash: r.evidence_hash,
  created_by: r.created_by,
  created_at: iso(r.created_at),
})

const toEvent = (r: Record<string, any>): PublicationEventView => ({
  id: r.id,
  link_id: r.link_id,
  product_id: r.product_id,
  store_id: r.store_id,
  kind: r.kind,
  approval_id: r.approval_id ?? null,
  status: r.status,
  before: json(r.before),
  intended: json(r.intended),
  after: r.after == null ? null : json(r.after),
  actor_type: r.actor_type,
  actor_id: r.actor_id,
  created_at: iso(r.created_at),
  finished_at: r.finished_at ? iso(r.finished_at) : null,
})

export type NewLaunchPackage = Omit<LaunchPackageView, "id" | "created_at">
export type NewPublicationEvent = Pick<
  PublicationEventView,
  | "link_id"
  | "product_id"
  | "store_id"
  | "kind"
  | "approval_id"
  | "before"
  | "intended"
  | "actor_type"
  | "actor_id"
>
export type EventFilter = {
  link_id?: string
  product_id?: string
  store_id?: string
  status?: PublicationStatus
  kind?: PublicationKind
}
export type Page = { limit?: number; offset?: number }

const pageOf = (p: Page = {}) => ({
  limit: Math.min(Math.max(Math.trunc(p.limit ?? 50), 1), 100),
  offset: Math.max(Math.trunc(p.offset ?? 0), 0),
})

/** `"col" = ?` conditions for the given ID filters; every value is an ID. */
function idWhere(filter: Record<string, string | undefined>): {
  cond: string
  params: unknown[]
} {
  const where = [`"deleted_at" is null`]
  const params: unknown[] = []
  for (const [col, v] of Object.entries(filter)) {
    if (v === undefined) continue
    where.push(`"${col}" = ?`)
    params.push(v)
  }
  return { cond: where.join(" and "), params }
}

/** Replaces a generated writer: always throws `write_forbidden`. */
const refuse = async (..._a: unknown[]): Promise<never> => {
  throw writeForbidden()
}

/**
 * store_launch module (product-lifecycle.md section 7.2): its own tables
 * only. Medusa records (sales channel, key, price list, links) are made by
 * `StoreSetup` (setup.ts), which holds the app container and calls this
 * service to read and write the profile.
 *
 * The generated writers are disabled, so `publication_enabled` changes only
 * through `setPublicationEnabled` (a signed-in admin user) and no other code
 * path edits a profile, a launch package or a publication event.
 */
class StoreLaunchModuleService extends MedusaService({
  StoreProfileRecord: StoreProfile,
  LaunchPackageRecord: LaunchPackage,
  PublicationEventRecord: PublicationEvent,
}) {
  createStoreProfileRecords = refuse
  updateStoreProfileRecords = refuse
  deleteStoreProfileRecords = refuse
  softDeleteStoreProfileRecords = refuse
  restoreStoreProfileRecords = refuse
  createLaunchPackageRecords = refuse
  updateLaunchPackageRecords = refuse
  deleteLaunchPackageRecords = refuse
  softDeleteLaunchPackageRecords = refuse
  restoreLaunchPackageRecords = refuse
  createPublicationEventRecords = refuse
  updatePublicationEventRecords = refuse
  deletePublicationEventRecords = refuse
  softDeletePublicationEventRecords = refuse
  restorePublicationEventRecords = refuse

  /** The store profile, or 404 `store_not_found`. */
  @InjectManager()
  async getStore(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<StoreProfileView> {
    if (!isId(store_id)) throw storeNotFound()
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "store_profile" where "id" = ? and "deleted_at" is null`,
      [store_id]
    )
    if (!rows[0]) throw storeNotFound()
    return toProfile(rows[0])
  }

  @InjectManager()
  async findStoreByChannel(
    sales_channel_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<StoreProfileView | null> {
    requireId(sales_channel_id, "sales_channel_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "store_profile" where "sales_channel_id" = ? and "deleted_at" is null`,
      [sales_channel_id]
    )
    return rows[0] ? toProfile(rows[0]) : null
  }

  @InjectManager()
  async listStores(
    @MedusaContext() sharedContext: Context = {}
  ): Promise<StoreProfileView[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "store_profile" where "deleted_at" is null order by "created_at" asc, "id" asc`
    )
    return rows.map(toProfile)
  }

  /**
   * Inserts the profile with `publication_enabled = false` and
   * `restart_required = true`. Idempotent per sales channel: a second call
   * returns the existing row unchanged (the unique index decides a race).
   */
  @InjectManager()
  async insertStoreProfile(
    input: NewStoreProfile,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ store: StoreProfileView; created: boolean }> {
    const sales_channel_id = requireId(
      input?.sales_channel_id,
      "sales_channel_id"
    )
    const publishable_key_id = requireId(
      input.publishable_key_id,
      "publishable_key_id"
    )
    const price_list_id = requireId(input.price_list_id, "price_list_id")
    if (input.market !== "nl" && input.market !== "de")
      throw invalidRequest("market must be nl or de")
    if (
      !Array.isArray(input.locales) ||
      input.locales.some((l) => typeof l !== "string")
    )
      throw invalidRequest("locales are invalid")
    if (typeof input.storefront_url !== "string" || !input.storefront_url)
      throw invalidRequest("storefront_url is invalid")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `insert into "store_profile" ("id", "sales_channel_id", "publishable_key_id", "price_list_id", "market", "currency", "locales", "storefront_url", "publication_enabled", "restart_required")
       values (?, ?, ?, ?, ?, 'eur', ?::jsonb, ?, false, true)
       on conflict do nothing returning *`,
      [
        generateEntityId(undefined, "acstore"),
        sales_channel_id,
        publishable_key_id,
        price_list_id,
        input.market,
        JSON.stringify(input.locales),
        input.storefront_url,
      ]
    )
    if (rows[0]) return { store: toProfile(rows[0]), created: true }
    const existing = await this.findStoreByChannel(
      sales_channel_id,
      sharedContext
    )
    if (!existing)
      // The conflict was on the key or the list: another store already uses it.
      throw new StoreLaunchError(
        "store_misconfigured",
        409,
        "the publishable key or price list already belongs to another store"
      )
    return { store: existing, created: false }
  }

  /**
   * The store switch (section 7.2): only a person signed in to the admin
   * (`auth_context.actor_type === "user"`) may change it; an API key, a job
   * or an agent gets 403 `publication_switch_forbidden`.
   */
  @InjectManager()
  async setPublicationEnabled(
    store_id: string,
    enabled: boolean,
    auth_context: AuthContextLike,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<StoreProfileView> {
    if (auth_context?.actor_type !== "user" || !isId(auth_context.actor_id))
      throw new StoreLaunchError(
        "publication_switch_forbidden",
        403,
        "only a signed-in admin user can change the store switch"
      )
    if (typeof enabled !== "boolean")
      throw invalidRequest("enabled must be a boolean")
    return this.updateFlag(
      sharedContext.manager as unknown as Sql,
      store_id,
      "publication_enabled",
      enabled,
      auth_context.actor_id
    )
  }

  /**
   * The measurement switch (product-lifecycle.md 8.1, D-033 item 2): counting
   * carts and checkout starts in this store. Off by default; only a signed-in
   * admin user changes it, like the publication switch.
   */
  @InjectManager()
  async setMeasurementCartCountsEnabled(
    store_id: string,
    enabled: boolean,
    auth_context: AuthContextLike,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<StoreProfileView> {
    if (auth_context?.actor_type !== "user" || !isId(auth_context.actor_id))
      throw new StoreLaunchError(
        "measurement_switch_forbidden",
        403,
        "only a signed-in admin user can change the measurement switch"
      )
    if (typeof enabled !== "boolean")
      throw invalidRequest("enabled must be a boolean")
    return this.updateFlag(
      sharedContext.manager as unknown as Sql,
      store_id,
      "measurement_cart_counts_enabled",
      enabled
    )
  }

  /** Clears `restart_required` (wave 3 decides how both processes confirm). */
  @InjectManager()
  async markRestarted(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<StoreProfileView> {
    return this.updateFlag(
      sharedContext.manager as unknown as Sql,
      store_id,
      "restart_required",
      false
    )
  }

  /** Sets `restart_required` again (a store's first price, section 7.2). */
  @InjectManager()
  async markRestartRequired(
    store_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<StoreProfileView> {
    return this.updateFlag(
      sharedContext.manager as unknown as Sql,
      store_id,
      "restart_required",
      true
    )
  }

  // ----- launch packages (append-only) ---------------------------------------

  /** Appends a package; callers build it in src/lib/launch/publish. */
  @InjectManager()
  async insertLaunchPackage(
    input: NewLaunchPackage,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LaunchPackageView> {
    for (const f of [
      "link_id",
      "product_id",
      "store_id",
      "validation_run_id",
    ] as const)
      requireId(input?.[f], f)
    if (!/^[0-9a-f]{64}$/.test(input.evidence_hash ?? ""))
      throw invalidRequest("evidence_hash is invalid")
    if (!/^[0-9a-f]{64}$/.test(input.catalogue_hash ?? ""))
      throw invalidRequest("catalogue_hash is invalid")
    if (!Array.isArray(input.prices) || !Array.isArray(input.readiness))
      throw invalidRequest("prices and readiness must be lists")
    requireId(input.created_by, "created_by")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `insert into "launch_package" ("id", "link_id", "product_id", "store_id", "validation_run_id", "prices", "catalogue_hash", "readiness", "evidence_hash", "created_by")
       values (?, ?, ?, ?, ?, ?::jsonb, ?, ?::jsonb, ?, ?) returning *`,
      [
        generateEntityId(undefined, "lpkg"),
        input.link_id,
        input.product_id,
        input.store_id,
        input.validation_run_id,
        JSON.stringify(input.prices),
        input.catalogue_hash,
        JSON.stringify(input.readiness),
        input.evidence_hash,
        input.created_by,
      ]
    )
    return toPackage(rows[0])
  }

  @InjectManager()
  async getLaunchPackage(
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<LaunchPackageView | null> {
    if (!isId(id)) return null
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "launch_package" where "id" = ? and "deleted_at" is null`,
      [id]
    )
    return rows[0] ? toPackage(rows[0]) : null
  }

  /** Newest first. */
  @InjectManager()
  async listLaunchPackages(
    filter: { link_id?: string; product_id?: string; store_id?: string } = {},
    page: Page = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ packages: LaunchPackageView[]; count: number }> {
    for (const [k, v] of Object.entries(filter))
      if (v !== undefined) requireId(v, k)
    const { cond, params } = idWhere({
      link_id: filter.link_id,
      product_id: filter.product_id,
      store_id: filter.store_id,
    })
    const { limit, offset } = pageOf(page)
    const sql = sharedContext.manager as unknown as Sql
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "launch_package" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "launch_package" where ${cond} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { packages: rows.map(toPackage), count: Number(count) }
  }

  // ----- publication events --------------------------------------------------

  /**
   * Inserts a `pending` event. The partial unique index on `approval_id`
   * refuses a second event for one approval (409 `approval_already_used`).
   */
  @InjectManager()
  async insertPublicationEvent(
    input: NewPublicationEvent,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PublicationEventView> {
    for (const f of ["link_id", "product_id", "store_id", "actor_id"] as const)
      requireId(input?.[f], f)
    if (!["publish", "unpublish", "rollback"].includes(input.kind))
      throw invalidRequest("kind is invalid")
    if (input.actor_type !== "admin" && input.actor_type !== "system")
      throw invalidRequest("actor_type is invalid")
    const approval_id =
      input.approval_id == null
        ? null
        : requireId(input.approval_id, "approval_id")
    if (input.kind === "publish" && approval_id === null)
      throw invalidRequest("a publication needs an approval")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `insert into "publication_event" ("id", "link_id", "product_id", "store_id", "kind", "approval_id", "status", "before", "intended", "actor_type", "actor_id")
       values (?, ?, ?, ?, ?, ?, 'pending', ?::jsonb, ?::jsonb, ?, ?)
       on conflict do nothing returning *`,
      [
        generateEntityId(undefined, "pubevt"),
        input.link_id,
        input.product_id,
        input.store_id,
        input.kind,
        approval_id,
        JSON.stringify(input.before),
        JSON.stringify(input.intended),
        input.actor_type,
        input.actor_id,
      ]
    )
    if (!rows[0])
      throw new StoreLaunchError(
        "approval_already_used",
        409,
        "this approval already belongs to a publication"
      )
    return toEvent(rows[0])
  }

  /**
   * Finishes a `pending` event once: `applied` or `failed`, with the state
   * read back. Null when the event is not pending any more (another process
   * finished it), so a finished event is never changed.
   */
  @InjectManager()
  async finishPublicationEvent(
    id: string,
    status: Exclude<PublicationStatus, "pending">,
    after: PublicationEventView["after"],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PublicationEventView | null> {
    requireId(id, "id")
    if (status !== "applied" && status !== "failed")
      throw invalidRequest("status is invalid")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "publication_event" set "status" = ?, "after" = ?::jsonb, "finished_at" = now(), "updated_at" = now()
       where "id" = ? and "status" = 'pending' and "deleted_at" is null returning *`,
      [status, after === null ? null : JSON.stringify(after), id]
    )
    return rows[0] ? toEvent(rows[0]) : null
  }

  @InjectManager()
  async getPublicationEvent(
    id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PublicationEventView | null> {
    if (!isId(id)) return null
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "publication_event" where "id" = ? and "deleted_at" is null`,
      [id]
    )
    return rows[0] ? toEvent(rows[0]) : null
  }

  /** Newest first. */
  @InjectManager()
  async listPublicationEvents(
    filter: EventFilter = {},
    page: Page = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ events: PublicationEventView[]; count: number }> {
    for (const k of ["link_id", "product_id", "store_id"] as const)
      if (filter[k] !== undefined) requireId(filter[k], k)
    if (
      filter.status !== undefined &&
      !["pending", "applied", "failed"].includes(filter.status)
    )
      throw invalidRequest("status is invalid")
    if (
      filter.kind !== undefined &&
      !["publish", "unpublish", "rollback"].includes(filter.kind)
    )
      throw invalidRequest("kind is invalid")
    const { cond, params } = idWhere({
      link_id: filter.link_id,
      product_id: filter.product_id,
      store_id: filter.store_id,
      status: filter.status,
      kind: filter.kind,
    })
    const { limit, offset } = pageOf(page)
    const sql = sharedContext.manager as unknown as Sql
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "publication_event" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "publication_event" where ${cond} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { events: rows.map(toEvent), count: Number(count) }
  }

  /** `pending` events created before `before`, oldest first. */
  @InjectManager()
  async listPendingPublicationEvents(
    before: Date,
    limit = 50,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PublicationEventView[]> {
    if (!(before instanceof Date) || Number.isNaN(before.getTime()))
      throw invalidRequest("before is invalid")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "publication_event" where "status" = 'pending' and "created_at" < ? and "deleted_at" is null
       order by "created_at" asc, "id" asc limit ?`,
      [before, Math.min(Math.max(Math.trunc(limit), 1), 500)]
    )
    return rows.map(toEvent)
  }

  /**
   * Which of these links the store publishes now: the newest applied event
   * of each link in this store links the product. One query for the whole
   * list; another store's events never count (AG-007-23).
   */
  @InjectManager()
  async liveLinkIds(
    store_id: string,
    link_ids: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<Set<string>> {
    requireId(store_id, "store_id")
    const ids = [...new Set(link_ids.map((id) => requireId(id, "link_id")))]
    if (!ids.length) return new Set()
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct on ("link_id") "link_id", "after" from "publication_event"
       where "store_id" = ? and "status" = 'applied' and "deleted_at" is null
         and "link_id" in (${ids.map(() => "?").join(", ")})
       order by "link_id", "finished_at" desc, "created_at" desc, "id" desc`,
      [store_id, ...ids]
    )
    return new Set(
      rows
        .filter(
          (r: Record<string, any>) => json(r.after)?.store?.linked === true
        )
        .map((r: Record<string, any>) => r.link_id as string)
    )
  }

  /**
   * The latest `applied` event of the product in each store: what the
   * publication record says each store shows now.
   */
  @InjectManager()
  async latestAppliedEvents(
    product_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<PublicationEventView[]> {
    requireId(product_id, "product_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select distinct on ("store_id") * from "publication_event"
       where "product_id" = ? and "status" = 'applied' and "deleted_at" is null
       order by "store_id", "finished_at" desc, "created_at" desc, "id" desc`,
      [product_id]
    )
    return rows.map(toEvent)
  }

  private async updateFlag(
    sql: Sql,
    store_id: string,
    column:
      | "publication_enabled"
      | "restart_required"
      | "measurement_cart_counts_enabled",
    value: boolean,
    actor_id?: string
  ): Promise<StoreProfileView> {
    if (!isId(store_id)) throw storeNotFound()
    // The publication switch also records who changed it and when (S-05).
    const who =
      column === "publication_enabled" && actor_id
        ? `, "publication_enabled_by" = ?, "publication_enabled_at" = now()`
        : ""
    const rows = await sql.execute(
      `update "store_profile" set "${column}" = ?${who}, "updated_at" = now()
       where "id" = ? and "deleted_at" is null returning *`,
      who ? [value, actor_id, store_id] : [value, store_id]
    )
    if (!rows[0]) throw storeNotFound()
    return toProfile(rows[0])
  }
}

export default StoreLaunchModuleService
