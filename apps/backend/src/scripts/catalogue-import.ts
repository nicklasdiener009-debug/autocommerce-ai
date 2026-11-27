import { readFileSync, statSync, writeFileSync } from "node:fs"
import type { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { LIMITS } from "../modules/catalogue-import/lib/schema"
import { runImport } from "../modules/catalogue-import/lib/run"
import { summarise } from "../modules/catalogue-import/lib/report"

/**
 * Catalogue import CLI (docs/architecture/catalogue-import.md section 2).
 *
 *   pnpm --filter @autocommerce/backend catalogue:import <file.csv|file.json>
 *     [apply] [confirm-updates] [publish] [report-out=<path>]
 *
 * Preview (nothing written) unless `apply`. Sample feeds (synthetic):
 * src/scripts/catalogue-samples/.
 */

const invalid = (message: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, message)

type Logger = { info(m: string): void; error(m: string): void }

const USAGE =
  "usage: catalogue:import <file.csv|file.json> [apply] [confirm-updates] [publish] [report-out=<path>]"

/**
 * `medusa exec` rejects unknown --flags and drops everything after `--`, so
 * the options are plain words.
 */
export function parseCliArgs(args: string[]) {
  const out = {
    file: "",
    apply: false,
    confirm_updates: false,
    publish: false,
    reportOut: "",
  }
  for (const a of args) {
    if (a === "apply") out.apply = true
    else if (a === "confirm-updates") out.confirm_updates = true
    else if (a === "publish") out.publish = true
    else if (a.startsWith("report-out="))
      out.reportOut = a.slice("report-out=".length)
    else if (!out.file && /\.(csv|json)$/i.test(a)) out.file = a
    else throw invalid(`unexpected argument "${a.slice(0, 40)}". ${USAGE}`)
  }
  if (!out.file) throw invalid(USAGE)
  return out
}

export default async function catalogueImportScript({
  container,
  args,
}: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const opts = parseCliArgs(args ?? [])
  if (statSync(opts.file).size > LIMITS.fileBytes) {
    throw invalid(`file exceeds ${LIMITS.fileBytes} bytes`)
  }
  const report = await runImport(container, {
    content: readFileSync(opts.file, "utf8"),
    filename: opts.file,
    apply: opts.apply,
    confirm_updates: opts.confirm_updates,
    publish: opts.publish,
  })
  for (const line of summarise(report).split("\n")) logger.info(line)
  if (opts.reportOut) {
    writeFileSync(opts.reportOut, JSON.stringify(report, null, 2) + "\n", {
      mode: 0o600,
    })
    logger.info(`[catalogue-import] report written to ${opts.reportOut}`)
  }
  if (report.status !== "completed") process.exitCode = 1
}
