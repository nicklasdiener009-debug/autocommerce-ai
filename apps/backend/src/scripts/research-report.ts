import { writeFileSync } from "node:fs"
import type { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { containerResearchDeps } from "../lib/research/medusa"
import { renderReportText, type ReportBody } from "../lib/research/report"
import { createReport } from "../lib/research/run"

/**
 * Research report CLI (section 5.2):
 *
 *   pnpm --filter @autocommerce/backend research:report [out=<path>]
 *
 * Stores the report and prints (or writes) its text rendering, every value
 * with its evidence class. Research score, not a demand forecast.
 */
export function parseReportArgs(args: string[] = []): { out?: string } {
  const out: { out?: string } = {}
  for (const a of args) {
    if (a.startsWith("out=") && a.length > 4) out.out = a.slice(4)
    else
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "usage: research:report [out=<path>]"
      )
  }
  return out
}

export default async function researchReport({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const opts = parseReportArgs(args)
  const report = await createReport(containerResearchDeps(container), {
    actor: { actor_type: "system", actor_id: "research_report_cli" },
  })
  const text = renderReportText(report.body_json as unknown as ReportBody)
  if (opts.out) {
    writeFileSync(opts.out, text + "\n", "utf8")
    logger.info(`research:report ${report.id} written to ${opts.out}`)
  } else {
    logger.info(`research:report ${report.id}\n${text}`)
  }
  return report
}
