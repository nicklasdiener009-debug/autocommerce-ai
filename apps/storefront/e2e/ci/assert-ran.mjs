// Fails when the named spec did not really run: Playwright's JSON report must
// hold, for every named project, at least one test of that file and none of
// them skipped (a spec that skips itself when its env is missing is a hole
// in CI, not a pass). Usage: node assert-ran.mjs <report.json> <spec file> <project...>
import { readFileSync } from "node:fs"

export function summarise(report, specFile) {
  const out = {}
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      if (!String(spec.file ?? suite.file ?? "").endsWith(specFile)) continue
      for (const t of spec.tests ?? []) {
        const row = (out[t.projectName] ??= { ran: 0, skipped: 0, failed: 0 })
        if (t.status === "skipped") row.skipped += 1
        else if (t.status === "expected" || t.status === "flaky") row.ran += 1
        else row.failed += 1
      }
    }
    for (const child of suite.suites ?? []) walk(child)
  }
  for (const suite of report.suites ?? []) walk(suite)
  return out
}

export function problems(summary, projects) {
  const bad = []
  for (const p of projects) {
    const row = summary[p]
    if (!row || row.ran + row.skipped + row.failed === 0)
      bad.push(`${p}: no tests found`)
    else if (row.skipped > 0) bad.push(`${p}: ${row.skipped} skipped`)
    else if (row.ran === 0) bad.push(`${p}: nothing passed`)
  }
  return bad
}

if (
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].split("/").pop())
) {
  const [file, spec, ...projects] = process.argv.slice(2)
  const summary = summarise(JSON.parse(readFileSync(file, "utf8")), spec)
  console.log(JSON.stringify(summary))
  const bad = problems(summary, projects)
  if (bad.length) {
    console.error(`::error title=${spec} did not run::${bad.join("; ")}`)
    process.exit(1)
  }
}
