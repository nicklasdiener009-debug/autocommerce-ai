jest.mock("../../workflows/finance/producers", () => ({
  backfillLedgerRefs: jest.fn(async () => ({
    orders: 1,
    created: 2,
    existing: 0,
    failed: 0,
    skipped: 0,
  })),
}))
import { backfillLedgerRefs } from "../../workflows/finance/producers"
import financeLedgerBackfill, {
  BACKFILL_DEFAULT_DAYS,
  backfillDays,
  config,
} from "../finance-ledger-backfill"

const NOW = new Date("2026-12-12T00:00:00Z")

function container() {
  const logs: string[] = []
  const logger = {
    info: (m: string) => logs.push(`info ${m}`),
    error: (m: string) => logs.push(`error ${m}`),
  }
  return { logs, resolve: () => logger } as any
}

beforeEach(() => jest.clearAllMocks())

describe("finance ledger backfill job", () => {
  it("is scheduled hourly under a stable name", () => {
    expect(config).toEqual({
      name: "ac-finance-ledger-backfill",
      schedule: "17 * * * *",
    })
  })
  it("does nothing unless FINANCE_LEDGER_BACKFILL=on", async () => {
    for (const v of [undefined, "off", "true", "ON"])
      await financeLedgerBackfill(
        container(),
        { FINANCE_LEDGER_BACKFILL: v },
        NOW
      )
    expect(backfillLedgerRefs).not.toHaveBeenCalled()
  })
  it("defaults to process.env (off unless set) and the current time", async () => {
    const before = process.env.FINANCE_LEDGER_BACKFILL
    delete process.env.FINANCE_LEDGER_BACKFILL
    await financeLedgerBackfill(container())
    expect(backfillLedgerRefs).not.toHaveBeenCalled()
    process.env.FINANCE_LEDGER_BACKFILL = "on"
    try {
      await financeLedgerBackfill(container())
      expect(backfillLedgerRefs).toHaveBeenCalledTimes(1)
    } finally {
      if (before === undefined) delete process.env.FINANCE_LEDGER_BACKFILL
      else process.env.FINANCE_LEDGER_BACKFILL = before
    }
  })
  it("replays the window of days and logs the counts", async () => {
    const c = container()
    const env = {
      FINANCE_LEDGER_BACKFILL: "on",
      FINANCE_LEDGER_BACKFILL_DAYS: "2",
    }
    await financeLedgerBackfill(c, env, NOW)
    expect(backfillLedgerRefs).toHaveBeenCalledWith(
      c,
      { since: new Date("2026-12-10T00:00:00Z") },
      { now: NOW, env }
    )
    expect(c.logs.join("\n")).toContain("backfill.done")
  })
  it("logs a failed run by code", async () => {
    ;(backfillLedgerRefs as jest.Mock).mockRejectedValueOnce({ code: "x1" })
    const c = container()
    await financeLedgerBackfill(c, { FINANCE_LEDGER_BACKFILL: "on" }, NOW)
    ;(backfillLedgerRefs as jest.Mock).mockRejectedValueOnce(null)
    await financeLedgerBackfill(c, { FINANCE_LEDGER_BACKFILL: "on" }, NOW)
    expect(c.logs).toEqual([
      expect.stringContaining("code=x1"),
      expect.stringContaining("code=unknown"),
    ])
  })
  it("uses the default and accepted range for the window", () => {
    expect(backfillDays({})).toBe(BACKFILL_DEFAULT_DAYS)
    for (const v of ["0", "91", "1.5", "x"])
      expect(backfillDays({ FINANCE_LEDGER_BACKFILL_DAYS: v })).toBe(7)
    expect(backfillDays({ FINANCE_LEDGER_BACKFILL_DAYS: "90" })).toBe(90)
    expect(backfillDays()).toBe(backfillDays(process.env))
  })
})
