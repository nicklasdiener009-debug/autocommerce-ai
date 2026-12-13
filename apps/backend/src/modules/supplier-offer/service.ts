import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils"
import SupplierOffer from "./models/supplier-offer"
import SupplierCostHistory from "./models/supplier-cost-history"
import SupplierPriceAlert from "./models/supplier-price-alert"
import SupplierStockHold from "./models/supplier-stock-hold"

type Row = Record<string, unknown>
export type AckRows = {
  alert: {
    id: string
    resolution: string
    acknowledged_at: Date
    acknowledged_by: string
  }
  /** Apply a pending cost only if the offer still holds the cost that was read. */
  offer?: {
    patch: Row & { id: string }
    expect: {
      cost_currency: string | null
      cost_amount_minor: string | null
      cost_source_sequence: string | null
      cost_order_at: string | null
    }
  }
  history?: Row
}

/** Conflict codes thrown inside the transaction (it rolls back). */
export const ACK_CONFLICT = {
  alert_not_open: "alert_not_open",
  cost_changed: "cost_changed",
  hold_not_open: "hold_not_open",
} as const

export type StockHoldCreate = {
  supplier_id: string
  fingerprint: string
  run_id: string
  previously_in_stock: number
  would_zero: number
  threshold_bp: number
  min_skus: number
}

const LOCKABLE = new Set([
  "supplier_price_alert",
  "supplier_offer",
  "supplier_stock_hold",
])
const ms = (v: unknown) =>
  v === null || v === undefined ? null : new Date(v as string).getTime()

/** Locks rows of one of this module's tables for the running transaction. */
async function lockRows(
  manager: unknown,
  table: string,
  ids: string[]
): Promise<Row[]> {
  if (!LOCKABLE.has(table)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_ARGUMENT,
      "table not lockable"
    )
  }
  if (!ids.length) return []
  const em = manager as any
  return em
    .getConnection()
    .execute(
      `select * from "${table}" where "id" in (${ids.map(() => "?").join(", ")}) and "deleted_at" is null for update`,
      ids,
      "all",
      em.getTransactionContext()
    )
}

type OfferChanges = {
  offers: Row[]
  history: Row[]
  alerts_create: Row[]
  alerts_update: Row[]
}

/**
 * Supplier offers, cost history and price alerts. The sync logic lives in
 * `src/lib/supplier/sync/`; this service only stores, in one transaction
 * per commit so an offer change and its history row cannot diverge.
 */
class SupplierOfferModuleService extends MedusaService({
  SupplierOffer,
  SupplierCostHistory,
  SupplierPriceAlert,
  SupplierStockHold,
}) {
  @InjectManager()
  async commitOfferChanges(
    changes: OfferChanges,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    await this.commitOfferChanges_(changes, sharedContext)
  }

  @InjectTransactionManager()
  protected async commitOfferChanges_(
    changes: OfferChanges,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    // Alerts are locked first (same order as acknowledgeAlertAtomic: alert,
    // then offer) so a run and an operator cannot deadlock or overwrite each
    // other. An acknowledgement of an alert that is no longer open is
    // dropped; any other change to it fails the commit (security M3).
    let alertUpdates = changes.alerts_update
    if (alertUpdates.length) {
      const rows = await lockRows(
        sharedContext.transactionManager,
        "supplier_price_alert",
        alertUpdates.map((a) => a.id as string)
      )
      const open = new Set(
        rows.filter((r) => r.status === "open").map((r) => r.id as string)
      )
      alertUpdates = alertUpdates.filter((a) => {
        if (open.has(a.id as string)) return true
        if (a.status === "acknowledged") return false
        throw new MedusaError(
          MedusaError.Types.CONFLICT,
          ACK_CONFLICT.alert_not_open
        )
      })
    }
    if (changes.offers.length) {
      await this.updateSupplierOffers(changes.offers as any, sharedContext)
    }
    if (changes.history.length) {
      await this.createSupplierCostHistories(
        changes.history as any,
        sharedContext
      )
    }
    if (changes.alerts_create.length) {
      await this.createSupplierPriceAlerts(
        changes.alerts_create as any,
        sharedContext
      )
    }
    if (alertUpdates.length) {
      await this.updateSupplierPriceAlerts(alertUpdates as any, sharedContext)
    }
  }

  /**
   * Operator decision on a price alert, atomically (security review M3):
   * the alert and the offer are locked (`SELECT ... FOR UPDATE`), the alert
   * must still be open and the offer must still hold the cost that was
   * read; otherwise nothing is written and a conflict code is thrown.
   */
  @InjectManager()
  async acknowledgeAlertAtomic(
    rows: AckRows,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    await this.acknowledgeAlertAtomic_(rows, sharedContext)
  }

  @InjectTransactionManager()
  protected async acknowledgeAlertAtomic_(
    rows: AckRows,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const [alert] = await lockRows(
      sharedContext.transactionManager,
      "supplier_price_alert",
      [rows.alert.id]
    )
    if (!alert || alert.status !== "open") {
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        ACK_CONFLICT.alert_not_open
      )
    }
    if (rows.offer) {
      const [offer] = await lockRows(
        sharedContext.transactionManager,
        "supplier_offer",
        [rows.offer.patch.id]
      )
      const e = rows.offer.expect
      if (
        !offer ||
        offer.cost_currency !== e.cost_currency ||
        offer.cost_amount_minor !== e.cost_amount_minor ||
        offer.cost_source_sequence !== e.cost_source_sequence ||
        ms(offer.cost_order_at) !== ms(e.cost_order_at)
      ) {
        throw new MedusaError(
          MedusaError.Types.CONFLICT,
          ACK_CONFLICT.cost_changed
        )
      }
      await this.updateSupplierOffers([rows.offer.patch] as any, sharedContext)
      if (rows.history) {
        await this.createSupplierCostHistories(
          [rows.history] as any,
          sharedContext
        )
      }
    }
    await this.updateSupplierPriceAlerts(
      [{ ...rows.alert, status: "acknowledged" }] as any,
      sharedContext
    )
  }

  /**
   * Opens a stock hold (B130-08) in one transaction: the supplier's active
   * hold is locked; one with the same fingerprint is returned as it is,
   * any other is closed as `superseded`. The partial unique index keeps
   * one active hold per supplier if two callers race.
   */
  @InjectManager()
  async openStockHold(
    input: StockHoldCreate,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ hold: Row; created: boolean }> {
    return this.openStockHold_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async openStockHold_(
    input: StockHoldCreate,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ hold: Row; created: boolean }> {
    const em = sharedContext.transactionManager as any
    const active: Row[] = await em
      .getConnection()
      .execute(
        `select * from "supplier_stock_hold" where "supplier_id" = ? and "status" in ('open', 'acknowledged') and "deleted_at" is null for update`,
        [input.supplier_id],
        "all",
        em.getTransactionContext()
      )
    const same = active.find((h) => h.fingerprint === input.fingerprint)
    if (same) return { hold: same, created: false }
    if (active.length) {
      // Plain SQL so the close runs before the insert below (the ORM
      // flushes inserts before updates, which would hit the partial
      // unique index of active holds).
      const ids = active.map((h) => h.id as string)
      await em
        .getConnection()
        .execute(
          `update "supplier_stock_hold" set "status" = 'closed', "resolution" = 'superseded', "closed_run_id" = ?, "updated_at" = now() where "id" in (${ids.map(() => "?").join(", ")})`,
          [input.run_id, ...ids],
          "run",
          em.getTransactionContext()
        )
    }
    const hold = await this.createSupplierStockHolds(
      { ...input, status: "open" } as any,
      sharedContext
    )
    return { hold: hold as unknown as Row, created: true }
  }

  /** Closes an active hold; a closed hold is left as it is. */
  @InjectManager()
  async closeStockHold(
    id: string,
    resolution: string,
    runId: string | null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    await this.closeStockHold_(id, resolution, runId, sharedContext)
  }

  @InjectTransactionManager()
  protected async closeStockHold_(
    id: string,
    resolution: string,
    runId: string | null,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const [hold] = await lockRows(
      sharedContext.transactionManager,
      "supplier_stock_hold",
      [id]
    )
    if (!hold || hold.status === "closed") return
    await this.updateSupplierStockHolds(
      [{ id, status: "closed", resolution, closed_run_id: runId }] as any,
      sharedContext
    )
  }

  /** Admin acknowledgement: only an `open` hold, atomically. */
  @InjectManager()
  async acknowledgeStockHold(
    id: string,
    actor: string,
    at: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    await this.acknowledgeStockHold_(id, actor, at, sharedContext)
  }

  @InjectTransactionManager()
  protected async acknowledgeStockHold_(
    id: string,
    actor: string,
    at: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const [hold] = await lockRows(
      sharedContext.transactionManager,
      "supplier_stock_hold",
      [id]
    )
    if (!hold || hold.status !== "open") {
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        ACK_CONFLICT.hold_not_open
      )
    }
    await this.updateSupplierStockHolds(
      [
        {
          id,
          status: "acknowledged",
          acknowledged_at: at,
          acknowledged_by: actor,
        },
      ] as any,
      sharedContext
    )
  }
}

export default SupplierOfferModuleService
