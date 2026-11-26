// Summarises e2e/results/perf.jsonl as a Markdown table (min, p50, p95, max
// in ms per metric and path). Used by the E2E workflow for the job summary;
// usage: node e2e/ci/perf-summary.mjs [path-to-perf.jsonl]
import { existsSync, readFileSync } from "node:fs"

const file =
  process.argv[2] ?? new URL("../results/perf.jsonl", import.meta.url).pathname
if (!existsSync(file)) {
  console.log("No performance samples were recorded (perf.jsonl missing).")
  process.exit(0)
}
const groups = new Map()
for (const line of readFileSync(file, "utf8").split("\n")) {
  if (!line.trim()) continue
  const s = JSON.parse(line)
  const key = s.path
    ? `${s.metric} ${s.path}`
    : s.locale
      ? `${s.metric} (${s.locale})`
      : s.metric
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(s.ms)
}
const pct = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
console.log("| Metric | n | min ms | p50 ms | p95 ms | max ms |")
console.log("|---|---|---|---|---|---|")
for (const [key, values] of [...groups].sort()) {
  const v = [...values].sort((a, b) => a - b)
  console.log(
    `| ${key} | ${v.length} | ${v[0]} | ${pct(v, 50)} | ${pct(v, 95)} | ${v[v.length - 1]} |`
  )
}
