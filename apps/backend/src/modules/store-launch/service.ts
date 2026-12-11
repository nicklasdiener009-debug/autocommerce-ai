import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import type { StoreProfile as StoreProfileView } from "../../lib/launch/types"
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

const toProfile = (r: Record<string, any>): StoreProfileView => ({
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
  created_at: new Date(r.created_at).toISOString(),
})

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
      enabled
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

  private async updateFlag(
    sql: Sql,
    store_id: string,
    column:
      | "publication_enabled"
      | "restart_required"
      | "measurement_cart_counts_enabled",
    value: boolean
  ): Promise<StoreProfileView> {
    if (!isId(store_id)) throw storeNotFound()
    const rows = await sql.execute(
      `update "store_profile" set "${column}" = ?, "updated_at" = now()
       where "id" = ? and "deleted_at" is null returning *`,
      [value, store_id]
    )
    if (!rows[0]) throw storeNotFound()
    return toProfile(rows[0])
  }
}

export default StoreLaunchModuleService
