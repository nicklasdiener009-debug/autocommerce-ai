import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
} from "@medusajs/framework/utils"
import SupplierOffer from "./models/supplier-offer"
import SupplierCostHistory from "./models/supplier-cost-history"
import SupplierPriceAlert from "./models/supplier-price-alert"

type Row = Record<string, unknown>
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
    if (changes.alerts_update.length) {
      await this.updateSupplierPriceAlerts(
        changes.alerts_update as any,
        sharedContext
      )
    }
  }
}

export default SupplierOfferModuleService
