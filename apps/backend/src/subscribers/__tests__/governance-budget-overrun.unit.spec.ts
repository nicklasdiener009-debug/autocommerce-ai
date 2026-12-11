import { RecordingExceptionPort } from "../../lib/ops/exception-port"
import governanceBudgetOverrun, {
  BUDGET_OVERRUN_EVENT,
  config,
  GLOBAL_STORE_KEY,
} from "../governance-budget-overrun"

function run(data: unknown, port = new RecordingExceptionPort()) {
  const container = { resolve: () => port }
  return governanceBudgetOverrun({
    event: { name: BUDGET_OVERRUN_EVENT, data },
    container,
  } as never).then(() => port)
}

const base = {
  event_id: "gevt_1",
  type: BUDGET_OVERRUN_EVENT,
  version: 1,
  occurred_at: "2026-12-11T18:00:00.000Z",
  source: "governance",
  correlation_id: "so:abc:attempt:1",
  idempotency_key: "overrun:res_1",
  entity: { account_id: "acc_1", reservation_id: "res_1" },
  payload: { currency: "EUR", limit_minor: 1000, spent_minor: 1200 },
}

describe("governance budget overrun subscriber", () => {
  it("listens to the governance event", () => {
    expect(config.event).toBe("ac.governance.budget_overrun")
  })

  it("opens one budget_overrun exception per reservation", async () => {
    const port = await run({ ...base, store_id: "sc_a" })
    await run({ ...base, store_id: "sc_a" }, port)
    expect(port.opened).toHaveLength(1)
    expect(port.opened[0]).toMatchObject({
      kind: "budget_overrun",
      store_id: "sc_a",
      subject_id: "res_1",
      dedupe_key: "budget_overrun:res_1",
      approval_required: true,
      evidence: { limit_minor: 1000, spent_minor: 1200, currency: "EUR" },
    })
  })

  it("files global accounts under the global store key", async () => {
    const port = await run({ ...base, store_id: null })
    expect(port.opened[0].store_id).toBe(GLOBAL_STORE_KEY)
  })

  it("records missing payload fields as null", async () => {
    const port = await run({
      ...base,
      store_id: "sc_a",
      entity: { reservation_id: "res_2" },
      payload: undefined,
    })
    expect(port.opened[0].evidence).toEqual({
      account_id: null,
      currency: null,
      limit_minor: null,
      spent_minor: null,
      correlation_id: base.correlation_id,
    })
  })

  it("ignores events without data", async () => {
    const port = await run(undefined)
    expect(port.opened).toHaveLength(0)
  })

  it("ignores events without a reservation id", async () => {
    const port = await run({ ...base, entity: {}, store_id: "sc_a" })
    expect(port.opened).toHaveLength(0)
  })
})
