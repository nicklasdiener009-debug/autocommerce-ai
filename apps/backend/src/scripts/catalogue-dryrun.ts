import { readFileSync, writeFileSync } from "node:fs"
import type { ExecArgs } from "@medusajs/framework/types"
import { evaluateFeed, renderReport } from "../lib/catalogue/launch-dryrun"

/**
 * Launch catalogue dry run (B164-04). Read-only: no import, no price write,
 * no network. Evaluates a supplier feed file against the 20 percent margin
 * floor and lists what would be unsellable.
 *
 *   pnpm --filter @autocommerce/backend catalogue:dryrun <feed.csv> [report-out=<path.md>]
 */
export default async function catalogueDryrun({ args }: ExecArgs) {
  const file = (args ?? []).find((a) => /\.csv$/i.test(a))
  const out = (args ?? []).find((a) => a.startsWith("report-out="))?.slice(11)
  if (!file)
    throw new Error("usage: catalogue:dryrun <feed.csv> [report-out=<path.md>]")
  const report = evaluateFeed(readFileSync(file, "utf8"))
  const md = renderReport(report)
  if (out) writeFileSync(out, md, { mode: 0o600 })
  else process.stdout.write(md)
  if (report.unsellable > 0) process.exitCode = 1
}
