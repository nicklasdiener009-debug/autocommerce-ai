import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(__dirname, "../../../../../..")
const dir = join(root, "docs/operations/incidents")

/** Alert rule id (apps/backend/src/lib/alerts/types.ts) -> runbook file. */
const RUNBOOK: Record<string, string> = {
  backend_down: "backend-down.md",
  job_failures: "job-failures.md",
  payment_refund_exceptions: "refund-failed.md",
  reconciliation_mismatch: "ledger-drift.md",
  support_backlog: "support-backlog.md",
  governance_pause: "governance-pause.md",
  dispute_opened: "dispute.md",
  shipment_after_cancel: "shipment-after-cancel.md",
  oversell: "oversell.md",
  oss_threshold: "oss-threshold.md",
  backup_stale: "backup-stale.md",
}

/** Signals that are not rule ids yet but have a runbook. */
const EXTRA = [
  "stock-mass-zero.md",
  "supplier-errors.md",
  "webhook-failures.md",
]

const ruleIds = (): string[] => {
  const src = readFileSync(join(__dirname, "../types.ts"), "utf8")
  const block = /export type AlertRuleId =([\s\S]*?)\n\n/.exec(src)
  if (!block) throw new Error("AlertRuleId union not found")
  return [...block[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1])
}

describe("incident runbooks", () => {
  it("every alert rule id in code has a runbook file", () => {
    const ids = ruleIds()
    expect(ids.length).toBeGreaterThan(0)
    for (const id of ids) {
      expect(RUNBOOK[id]).toBeDefined()
      expect(existsSync(join(dir, RUNBOOK[id]))).toBe(true)
    }
  })

  it("extra runbooks exist and every runbook has the five parts", () => {
    for (const f of [...Object.values(RUNBOOK), ...EXTRA]) {
      const text = readFileSync(join(dir, f), "utf8")
      for (const part of ["**Meaning.**", "**Who acts.**", "**Safe first step.**", "**Do NOT.**", "**Safe to ignore.**"]) {
        expect(text).toContain(part)
      }
    }
  })
})
