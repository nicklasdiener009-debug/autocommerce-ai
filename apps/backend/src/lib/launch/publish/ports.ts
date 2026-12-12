import type LifecycleModuleService from "../../../modules/lifecycle/service"
import type StoreLaunchModuleService from "../../../modules/store-launch/service"
import type { SetupProblem } from "../../../modules/store-launch/rules"
import type { SafeLogger } from "../../supplier/contract"
import type { LockPort } from "../../supplier/orchestrator/lock"
import type { ValidationDeps } from "../../validation/run/ports"
import type { PauseStatusCheck } from "../../ops/pause-guard"
import type { ProductStatus, StorePrice, StoreProfile } from "../types"

/**
 * What launch and publication need, as ports (product-lifecycle.md section
 * 7.2). medusa.ts wires the real modules and workflows; tests can wrap any
 * port, for example to stop a publication after a given step.
 */

import type { ProductContentFacts } from "./content-gate"

/** Medusa product and store-price reads and writes for one store. */
export interface CataloguePort {
  /** Null when the product does not exist. */
  product(
    product_id: string
  ): Promise<{ status: string; channel_ids: string[] } | null>
  /** Image alt texts and parcel data for the content gate; null when absent. */
  contentFacts(product_id: string): Promise<ProductContentFacts | null>
  /** Upserts region-less rows in the store's own list (store_launch service). */
  setStorePrices(store: StoreProfile, prices: StorePrice[]): Promise<void>
  /** Deletes every row of these variants from the store's own list. */
  removeStorePrices(store: StoreProfile, variant_ids: string[]): Promise<void>
  link(product_id: string, sales_channel_id: string): Promise<void>
  unlink(product_id: string, sales_channel_id: string): Promise<void>
  /** `updateProductsWorkflow` with `status` only, never `sales_channels`. */
  setStatus(product_id: string, status: ProductStatus): Promise<void>
}

export type StoreLaunchPort = Pick<
  StoreLaunchModuleService,
  | "getStore"
  | "listStores"
  | "insertLaunchPackage"
  | "getLaunchPackage"
  | "listLaunchPackages"
  | "listPublicationEvents"
  | "insertPublicationEvent"
  | "finishPublicationEvent"
  | "getPublicationEvent"
  | "listPendingPublicationEvents"
  | "latestAppliedEvents"
  | "liveLinkIds"
>

export type LifecyclePort = Pick<
  LifecycleModuleService,
  | "currentState"
  | "recordTransition"
  | "requestApproval"
  | "getApproval"
  | "consumeApproval"
  | "isApprovalValid"
  | "listApprovals"
>

export type LaunchDeps = {
  validation: ValidationDeps
  stores: StoreLaunchPort
  /** The store setup check (`StoreSetup.inspectStore`); empty means ok. */
  inspectStore(store_id: string): Promise<SetupProblem[]>
  lifecycle: LifecyclePort
  catalogue: CataloguePort
  lock: LockPort
  logger: SafeLogger
  now(): Date
  /**
   * Governance pause status (commerce-operations.md 6.5, AG-015-09). A
   * `publication` pause (or global, store, action category) stops new
   * publications (anything but `clear` refuses) and makes the recovery job
   * undo a pending one (only on a definite `paused`; `unknown` is retried).
   */
  pauseStatus: PauseStatusCheck
}

/** Who acts: a signed-in admin user (`admin`) or the recovery job (`system`). */
export type PublicationActor = {
  actor_type: "admin" | "system"
  actor_id: string
}
