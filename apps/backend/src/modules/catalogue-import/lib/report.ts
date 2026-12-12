import { redactPersonalText } from "../../../lib/privacy"
import { toCsv } from "./csv"
import type { FatalError } from "./parse"
import type { PlanFlags, PlanRecord } from "./plan"

/** Import report (catalogue-import.md section 7). Catalogue data only. */
export type ImportReport = {
  id: string
  source_id: string
  mode: "preview" | "apply"
  status: "completed" | "partial" | "failed"
  started_at: string
  finished_at: string
  file_sha256: string
  format: string | null
  flags: PlanFlags
  fatal: FatalError | null
  categories_created: number
  counts: Record<string, number>
  records: PlanRecord[]
  /** Set for supplier-pipeline runs only (section 10). */
  profile?: "supplier"
  sync_run_id?: string
}

export function countRecords(records: PlanRecord[]): Record<string, number> {
  const counts: Record<string, number> = {
    products: records.length,
    create: 0,
    unchanged: 0,
    update: 0,
    update_minor: 0,
    conflict: 0,
    invalid: 0,
    needs_confirmation: 0,
    would_apply: 0,
    applied: 0,
    failed: 0,
    warnings: 0,
  }
  for (const r of records) {
    counts[r.action] += 1
    if (
      r.result === "needs_confirmation" ||
      r.result === "would_apply" ||
      r.result === "applied" ||
      r.result === "failed"
    ) {
      counts[r.result] += 1
    }
    counts.warnings += r.warnings.length
  }
  return counts
}

export function summarise(report: ImportReport): string {
  const c = report.counts
  const lines = [
    `catalogue import ${report.mode} ${report.status} (run ${report.id}, source ${report.source_id})`,
  ]
  if (report.fatal) {
    lines.push(
      `stopped: ${report.fatal.code}: ${redactPersonalText(report.fatal.message)}${report.fatal.line ? ` (line ${report.fatal.line})` : ""}`
    )
    return lines.join("\n")
  }
  lines.push(
    `products ${c.products}: create ${c.create}, update ${c.update}, minor update ${c.update_minor}, unchanged ${c.unchanged}, conflict ${c.conflict}, invalid ${c.invalid}`
  )
  if (report.mode === "apply")
    lines.push(
      `applied ${c.applied}, failed ${c.failed}, needs confirmation ${c.needs_confirmation}`
    )
  else
    lines.push(
      `would apply ${c.would_apply}, needs confirmation ${c.needs_confirmation} (preview: nothing written)`
    )
  for (const r of report.records) {
    if (r.action === "unchanged" && !r.warnings.length) continue
    const why = [
      ...r.errors.map((e) => `${e.code}${e.path ? ` at ${e.path}` : ""}`),
      ...r.warnings.map((w) => w.code),
    ]
    lines.push(
      `  ${r.external_id}: ${r.action} -> ${r.result}${why.length ? ` [${why.join(", ")}]` : ""}`
    )
  }
  return lines.join("\n")
}

/** Per-record CSV export; every cell is formula-neutralised. */
export function reportCsv(report: ImportReport): string {
  return toCsv(
    [
      "external_id",
      "action",
      "result",
      "product_id",
      "handle",
      "changes",
      "errors",
      "warnings",
    ],
    report.records.map((r) => [
      r.external_id,
      r.action,
      r.result,
      r.product_id ?? "",
      r.handle ?? "",
      r.changes
        .map((c) => `${c.field}${c.target ? `(${c.target})` : ""}`)
        .join("; "),
      r.errors.map((e) => `${e.code}: ${e.message}`).join("; "),
      r.warnings.map((w) => w.code).join("; "),
    ])
  )
}
