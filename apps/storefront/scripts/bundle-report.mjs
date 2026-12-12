// Client JS budget report (B116-06). Run after `next build`.
// Usage: node scripts/bundle-report.mjs [--budget-kb 200]
// Reads .next/diagnostics/route-bundle-stats.json and .next/build-manifest.json.
// The polyfill chunk is nomodule (modern browsers never load it), so it is
// reported separately and excluded from the budgeted totals.
import { readFileSync, readdirSync, statSync } from "node:fs"
import { gzipSync } from "node:zlib"
import { join } from "node:path"

const budgetKb =
  Number(process.argv[process.argv.indexOf("--budget-kb") + 1]) || 200
const gz = (p) => gzipSync(readFileSync(p), { level: 9 }).length
const kb = (n) => (n / 1024).toFixed(1)

const stats = JSON.parse(
  readFileSync(".next/diagnostics/route-bundle-stats.json", "utf8")
)
const manifest = JSON.parse(readFileSync(".next/build-manifest.json", "utf8"))
const polyfills = new Set(
  (manifest.polyfillFiles ?? []).map((f) => `.next/${f}`)
)

const walk = (d) =>
  readdirSync(d).flatMap((f) => {
    const p = join(d, f)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".js") ? [p] : []
  })
const all = walk(".next/static")
const polyGz = all
  .filter((p) => polyfills.has(p))
  .reduce((s, p) => s + gz(p), 0)
const totalGz = all
  .filter((p) => !polyfills.has(p))
  .reduce((s, p) => s + gz(p), 0)

let worst = 0
console.log("First-load JS per route (gzip, excl. nomodule polyfills):")
for (const r of stats
  .map((r) => ({
    route: r.route,
    g: r.firstLoadChunkPaths
      .filter((p) => !polyfills.has(p))
      .reduce((s, p) => s + gz(p), 0),
  }))
  .sort((a, b) => b.g - a.g)) {
  worst = Math.max(worst, r.g)
  console.log(`${kb(r.g).padStart(7)} KB  ${r.route}`)
}
console.log(
  `All client JS (excl. polyfills): ${kb(totalGz)} KB; nomodule polyfills: ${kb(polyGz)} KB`
)
console.log(`Worst route first load: ${kb(worst)} KB; budget ${budgetKb} KB`)
if (totalGz / 1024 > budgetKb) {
  console.error("OVER BUDGET")
  process.exit(1)
}
