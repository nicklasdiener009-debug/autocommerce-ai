import { readFileSync, statSync, writeFileSync } from "node:fs"
import type { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import {
  SUPPLIER_ID,
  type RunKind,
  type SyncDomain,
} from "../lib/supplier/contract"
import { containerDeps, executeRun } from "../lib/supplier/orchestrator/run"
import { researchExport } from "../lib/supplier/quality/export"

/**
 * Supplier sync CLI (supplier-pipeline.md section 13):
 *
 *   pnpm --filter @autocommerce/backend supplier:sync <supplier> <kind>
 *     [domain=<catalogue|stock|cost>] [file=<path>] [confirm-updates]
 *     [report-out=<path>]
 *   pnpm --filter @autocommerce/backend supplier:sync research-export
 *     [supplier=<id>] out=<path>
 *
 * `medusa exec` rejects --flags, so options are plain words.
 */

export const FEED_MAX_BYTES = 5 * 1024 * 1024
const KINDS: RunKind[] = [
  "full_import",
  "incremental",
  "stock_only",
  "price_only",
  "validation_only",
  "recovery",
]
const DOMAINS: SyncDomain[] = ["catalogue", "stock", "cost"]
const USAGE =
  "usage: supplier:sync <supplier> <kind> [domain=<d>] [file=<path>] [confirm-updates] [report-out=<path>] | supplier:sync research-export [supplier=<id>] out=<path>"

const invalid = (m: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, m)

export type CliCommand =
  | {
      cmd: "sync"
      supplier_id: string
      kind: RunKind
      domain?: SyncDomain
      file?: string
      confirm_updates: boolean
      report_out?: string
    }
  | { cmd: "export"; supplier_id?: string; out: string }

export function parseCliArgs(args: string[]): CliCommand {
  const [first, ...rest] = args
  if (first === "research-export") {
    let supplier_id: string | undefined
    let out = ""
    for (const a of rest) {
      if (a.startsWith("supplier=")) supplier_id = a.slice(9)
      else if (a.startsWith("out=")) out = a.slice(4)
      else throw invalid(`unexpected argument "${a.slice(0, 40)}". ${USAGE}`)
    }
    if (!out) throw invalid(USAGE)
    if (supplier_id !== undefined && !SUPPLIER_ID.test(supplier_id))
      throw invalid("invalid supplier id")
    return { cmd: "export", supplier_id, out }
  }
  const [kind, ...opts] = rest
  if (!first || !SUPPLIER_ID.test(first)) throw invalid(USAGE)
  if (!KINDS.includes(kind as RunKind)) throw invalid(`unknown kind. ${USAGE}`)
  const out: CliCommand = {
    cmd: "sync",
    supplier_id: first,
    kind: kind as RunKind,
    confirm_updates: false,
  }
  for (const a of opts) {
    if (a === "confirm-updates") out.confirm_updates = true
    else if (
      a.startsWith("domain=") &&
      DOMAINS.includes(a.slice(7) as SyncDomain)
    )
      out.domain = a.slice(7) as SyncDomain
    else if (a.startsWith("file=") && a.length > 5) out.file = a.slice(5)
    else if (a.startsWith("report-out=") && a.length > 11)
      out.report_out = a.slice(11)
    else throw invalid(`unexpected argument "${a.slice(0, 40)}". ${USAGE}`)
  }
  return out
}

type Logger = { info(m: string): void; error(m: string): void }

export default async function supplierSyncScript({
  container,
  args,
}: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const cmd = parseCliArgs(args ?? [])
  const deps = containerDeps(container)
  if (cmd.cmd === "export") {
    const data = await researchExport(deps, { supplier_id: cmd.supplier_id })
    writeFileSync(cmd.out, JSON.stringify(data, null, 2) + "\n", {
      mode: 0o600,
    })
    logger.info(
      `[supplier-sync] research export: ${data.items.length} products written to ${cmd.out}`
    )
    return
  }
  let upload: string | undefined
  if (cmd.file) {
    if (statSync(cmd.file).size > FEED_MAX_BYTES)
      throw invalid(`file exceeds ${FEED_MAX_BYTES} bytes`)
    upload = readFileSync(cmd.file, "utf8")
  }
  const run = await executeRun(deps, {
    supplier_id: cmd.supplier_id,
    kind: cmd.kind,
    domain: cmd.domain,
    trigger: "manual",
    upload,
    confirm_updates: cmd.confirm_updates,
  })
  const c = run.counts
  logger.info(
    `[supplier-sync] run ${run.id} ${run.kind} (${run.domain}) ${run.status}: fetched ${c.fetched}, valid ${c.valid}, quarantined ${c.quarantined}, applied ${c.applied}, unchanged ${c.unchanged}, stale ${c.stale}, failed ${c.failed}`
  )
  const codes = Object.entries(run.error_summary)
  if (codes.length)
    logger.info(
      `[supplier-sync] codes: ${codes.map(([k, v]) => `${k}=${v}`).join(", ")}`
    )
  if (cmd.report_out) {
    writeFileSync(cmd.report_out, JSON.stringify(run, null, 2) + "\n", {
      mode: 0o600,
    })
  }
  if (run.status !== "succeeded") process.exitCode = 1
}
