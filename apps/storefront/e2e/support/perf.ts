// Collects timings for docs/operations/performance-baseline.md. Each sample
// is appended as one JSON line to e2e/results/perf.jsonl; the workflow
// summarises the file and uploads it as an artifact.
import { appendFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"

const dir = join(__dirname, "..", "results")

export function recordTiming(
  metric: string,
  ms: number,
  extra: Record<string, unknown> = {}
) {
  mkdirSync(dir, { recursive: true })
  appendFileSync(
    join(dir, "perf.jsonl"),
    JSON.stringify({
      metric,
      ms: Math.round(ms * 10) / 10,
      at: new Date().toISOString(),
      ...extra,
    }) + "\n"
  )
}
