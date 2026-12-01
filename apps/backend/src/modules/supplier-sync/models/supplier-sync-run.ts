import { model } from "@medusajs/framework/utils"

/**
 * One supplier synchronisation run and its report (supplier-pipeline.md
 * section 11). Codes, counts, IDs and catalogue data only: no secrets, no
 * URLs with queries, no response bodies, no customer data.
 */
const SupplierSyncRun = model
  .define("supplier_sync_run", {
    id: model.id({ prefix: "ssrun" }).primaryKey(),
    supplier_id: model.text(),
    domain: model.enum(["catalogue", "stock", "cost"]),
    kind: model.enum([
      "full_import",
      "incremental",
      "stock_only",
      "price_only",
      "validation_only",
      "recovery",
    ]),
    /** The kind actually fetched (a recovery run resumes the kind it recovers). */
    effective_kind: model.text(),
    trigger: model.enum(["manual", "scheduled"]),
    status: model.enum([
      "queued",
      "running",
      "succeeded",
      "partial",
      "failed",
      "cancelled",
    ]),
    started_at: model.dateTime(),
    finished_at: model.dateTime().nullable(),
    attempt: model.number().default(1),
    recovers_run_id: model.text().nullable(),
    checkpoint_in: model.json().nullable(),
    checkpoint_out: model.json().nullable(),
    counts: model.json(),
    error_summary: model.json(),
    source_meta: model.json(),
    catalogue_import_run_id: model.text().nullable(),
    /** At most QUARANTINE_STORED records; counts.quarantined has the total. */
    quarantine: model.json(),
    /** Derived results by code (no input observation), apart from counts. */
    derived_results: model.json().nullable(),
  })
  .indexes([
    { on: ["supplier_id", "domain", "started_at"] },
    { on: ["status"] },
  ])

export default SupplierSyncRun
