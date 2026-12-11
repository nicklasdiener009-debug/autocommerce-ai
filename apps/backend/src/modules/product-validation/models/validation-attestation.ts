import { model } from "@medusajs/framework/utils"

/**
 * Admin attestation for stage 9 (safety, legal, IP) and flagged claims. Append-only; the latest
 * row per (link_id, kind) counts. `decided_at` rises strictly per key, so the
 * latest row is never ambiguous.
 */
const ValidationAttestation = model
  .define("validation_attestation", {
    id: model.id({ prefix: "vatt" }).primaryKey(),
    link_id: model.text(),
    kind: model.enum(["safety", "legal", "ip", "claims"]),
    decision: model.enum(["confirmed", "rejected"]),
    reason_code: model.text(),
    catalogue_hash: model.text(),
    decided_by: model.text(),
    decided_at: model.dateTime(),
  })
  .indexes([{ on: ["link_id", "kind", "decided_at"] }])

export default ValidationAttestation
