import { RecordingExceptionPort } from "../../../lib/ops/exception-port"
import type {
  GovernancePort,
  PauseScope,
} from "../../../lib/ops/governance-port"
import { DenyAllGovernance } from "../../../lib/ops/governance-port"
import { buildState } from "../../../lib/commerce-ceo/state"
import type { BusinessState } from "../../../lib/commerce-ceo/types"
import type {
  CycleRow,
  DecisionRow,
} from "../../../modules/commerce-ceo/service"
import {
  DEAD_LETTER_KIND,
  ENABLED_AGENT_COUNT,
  claimCycle,
  openDeadLetter,
  resolveDeps,
  runClaimedCycle,
  type ApprovalGateway,
  type CeoDeps,
} from "../run"

const STORE = "acstore_run"
const OBS = "2026-12-11T11:00:00.000Z"
const NOW = Date.parse("2026-12-11T12:00:00.000Z")

function state(
  orders24 = 0,
  openCases = 0,
  extra: Partial<BusinessState> = {}
): BusinessState {
  return {
    ...buildState(STORE, new Date(NOW), {
      orders: {
        ok: true,
        observed_at: OBS,
        metrics: { "orders.count_24h": orders24, "orders.count_7d": 50 },
      },
      supplier_orders: { ok: false, reason: "source_not_installed" },
      exceptions: {
        ok: true,
        observed_at: OBS,
        metrics: {
          "exceptions.open_count": 0,
          "exceptions.high_open_count": 0,
        },
      },
      ledger: {
        ok: true,
        observed_at: OBS,
        metrics: {
          "ledger.estimated_entries_7d": 0,
          "ledger.pending_entries_7d": 0,
        },
      },
      support: {
        ok: true,
        observed_at: OBS,
        metrics: {
          "support.open_cases": openCases,
          "support.escalated_cases": 0,
        },
      },
    }),
    ...extra,
  }
}

/** In-memory stand-in for the commerce_ceo service (the module test covers the real one). */
function fakeCeo() {
  const cycles: CycleRow[] = []
  const decisions: DecisionRow[] = []
  const outcomes: string[] = []
  let n = 0
  const ceo = {
    cycles,
    decisions,
    outcomes,
    objectives: [] as any[],
    lease: true,
    async holdsLease() {
      return ceo.lease
    },
    logs: [] as any[],
    async claimCycle(input: any, actor: any) {
      const existing = cycles.find(
        (c) => c.idempotency_key === input.idempotency_key
      )
      if (existing) return { cycle: existing, created: false, stale: [] }
      const c: CycleRow = {
        id: `bcyc_${++n}`,
        store_id: input.store_id,
        kind: input.kind,
        idempotency_key: input.idempotency_key,
        status: "running",
        max_steps: input.max_steps,
        max_runtime_ms: input.max_runtime_ms,
        steps_done: 0,
        started_at: new Date(NOW),
        finished_at: null,
        stop_reason: null,
        step_log: [],
        requested_by_type: actor.type,
        requested_by: actor.id,
        error_code: null,
        exception_id: null,
      }
      cycles.push(c)
      const stale = cycles.filter((x) => x.idempotency_key === "stale")
      return { cycle: c, created: true, stale }
    },
    async finishCycle(id: string, _s: string, r: any) {
      const c = cycles.find((x) => x.id === id)!
      Object.assign(c, {
        status: r.status,
        stop_reason: r.stop_reason,
        steps_done: r.steps_done,
        step_log: r.log,
      })
      return c
    },
    async deadLetterCycle(id: string, _s: string, code: string, log: any) {
      const c = cycles.find((x) => x.id === id)!
      Object.assign(c, {
        status: "dead_lettered",
        error_code: code,
        step_log: log,
      })
      return c
    },
    async linkCycleException(id: string, _s: string, ex: string) {
      cycles.find((x) => x.id === id)!.exception_id = ex
    },
    async getCycle(id: string) {
      return cycles.find((x) => x.id === id)!
    },
    async listObjectives() {
      return ceo.objectives
    },
    async cycleLogsSince() {
      return ceo.logs
    },
    async findOpenDecision(_s: string, agent: string, trigger: string) {
      return (
        decisions.find(
          (d) =>
            d.agent_id === agent &&
            d.trigger === trigger &&
            !d.outcome &&
            ["recorded", "awaiting_approval", "approved"].includes(
              d.execution_status
            )
        ) ?? null
      )
    },
    async recordDecision(
      store_id: string,
      cycle_id: string,
      draft: any,
      key: string,
      policy_version: string | null = null
    ) {
      const found = decisions.find((d) => d.idempotency_key === key)
      if (found) return { decision: found, created: false }
      const d = {
        ...draft,
        id: `bdec_${++n}`,
        store_id,
        cycle_id,
        idempotency_key: key,
        policy_version,
        approval_id: null,
        execution_status: "recorded",
        outcome: null,
        created_at: new Date(NOW),
      } as DecisionRow
      decisions.push(d)
      return { decision: d, created: true }
    },
    async linkApproval(id: string, _s: string, approval_id: string) {
      const d = decisions.find((x) => x.id === id)!
      Object.assign(d, { approval_id, execution_status: "awaiting_approval" })
      return d
    },
    async markBlocked(id: string) {
      decisions.find((x) => x.id === id)!.execution_status = "blocked"
    },
    async awaitingApproval() {
      return decisions.filter((d) => d.execution_status === "awaiting_approval")
    },
    async syncApprovalStatus(id: string, _s: string, status: any) {
      const d = decisions.find((x) => x.id === id)!
      if (d.execution_status !== "awaiting_approval") return false
      d.execution_status = status
      return true
    },
    async dueForOutcome(_s: string, before: Date) {
      return decisions.filter((d) => !d.outcome && d.created_at <= before)
    },
    async recordOutcome(id: string, _s: string, outcome: any) {
      const d = decisions.find((x) => x.id === id)!
      d.outcome = outcome
      outcomes.push(id)
      return {
        decision: d,
        learning: {
          proposal_status: outcome.met === false ? "proposed" : "none",
        } as any,
      }
    },
  }
  return ceo
}

const openGovernance = (
  paused: (s: PauseScope) => boolean = () => false
): GovernancePort => ({
  authorize: jest.fn(),
  confirm: jest.fn(),
  isPaused: async (s) => paused(s),
})

function makeDeps(over: Partial<CeoDeps> = {}, s: BusinessState = state()) {
  const ceo = fakeCeo()
  const exceptions = new RecordingExceptionPort()
  const approvals: ApprovalGateway & {
    requests: any[]
    answers: Record<string, string>
    pending: any[]
  } = {
    requests: [],
    answers: {},
    pending: [],
    async listApprovals() {
      return this.pending
    },
    async requestApproval(input, actor) {
      this.requests.push({ input, actor })
      return { id: `gapr_${this.requests.length}` }
    },
    async getApproval(id) {
      return { decision: this.answers[id] ?? "pending" }
    },
  }
  const warnings: string[] = []
  let t = NOW
  const deps: CeoDeps = {
    ceo: ceo as never,
    governance: openGovernance(),
    approvals,
    exceptions,
    readState: async () => s,
    now: () => (t += 10),
    effect_mode: "simulation",
    warn: (c) => warnings.push(c),
    ...over,
  }
  return { deps, ceo, exceptions, approvals, warnings }
}

const admin = { type: "admin" as const, id: "user_1" }
const start = async (deps: CeoDeps, key = "k1", over = {}) =>
  (
    await claimCycle(
      deps,
      { store_id: STORE, kind: "manual", idempotency_key: key, ...over },
      admin
    )
  ).cycle

describe("operating cycle executor", () => {
  it("runs every agent, records decisions and asks approvals as the agent actor (never a user)", async () => {
    const { deps, ceo, approvals } = makeDeps({}, state(0, 40))
    ceo.objectives = [
      {
        key: "ops",
        version: 1,
        targets: [
          { metric: "orders.count_24h", op: "min", value: 3 },
          { metric: "support.open_cases", op: "max", value: 25 },
        ],
      },
    ]
    const c = await runClaimedCycle(deps, await start(deps))
    expect(c.status).toBe("completed")
    expect(c.steps_done).toBe(ENABLED_AGENT_COUNT + 2)
    expect(
      ceo.decisions.map((d) => [d.agent_id, d.trigger, d.execution_status])
    ).toEqual([
      ["support_triage", "objective_miss:support.open_cases", "recorded"],
      ["ceo_planner", "objective_miss:orders.count_24h", "awaiting_approval"],
    ])
    expect(approvals.requests).toHaveLength(1)
    expect(approvals.requests[0].actor).toEqual({
      type: "agent",
      id: "ceo_planner",
    })
    expect(approvals.requests[0].input).toMatchObject({
      action: "campaign.draft",
      effect_mode: "simulation",
      store_id: STORE,
      reason_code: "orders_below_target",
      evidence: { decision_id: ceo.decisions[1].id },
    })
    const fulfil = c.step_log.find(
      (l) => l.step === "agent:fulfilment_monitor"
    )!
    expect(fulfil.counts).toMatchObject({ recorded: 0 })
  })

  it("checks the pause of the requested action itself: an advertising pause holds campaign.draft (review M2)", async () => {
    let advertising = true
    const scopes: PauseScope[] = []
    const { deps, ceo, approvals } = makeDeps(
      {
        governance: openGovernance((sc) => {
          scopes.push(sc)
          return advertising && sc.action.startsWith("campaign.")
        }),
      },
      state(0, 0)
    )
    ceo.objectives = [
      {
        key: "ops",
        version: 1,
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      },
    ]
    const c1 = await runClaimedCycle(deps, await start(deps, "a"))
    expect(c1.status).toBe("completed")
    expect(approvals.requests).toHaveLength(0)
    expect(ceo.decisions[0]).toMatchObject({
      execution_status: "recorded",
      approval_id: null,
      policy_version: "governance-policy-v1",
    })
    expect(
      c1.step_log.find((l) => l.step === "agent:ceo_planner")!.counts
    ).toMatchObject({ held_by_pause: 1 })
    expect(scopes).toContainEqual({
      action: "campaign.draft",
      store_id: STORE,
      agent_id: "ceo_planner",
    })
    advertising = false
    await runClaimedCycle(deps, await start(deps, "b"))
    expect(ceo.decisions).toHaveLength(1)
    expect(approvals.requests).toHaveLength(1)
    expect(ceo.decisions[0].execution_status).toBe("awaiting_approval")
  })

  it("reuses an approval already requested for the decision instead of asking twice (review L3)", async () => {
    const { deps, ceo, approvals } = makeDeps({}, state(0, 0))
    ceo.objectives = [
      {
        key: "ops",
        version: 1,
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      },
    ]
    ceo.linkApproval = async () =>
      Promise.reject(new Error("crash after request"))
    await runClaimedCycle(deps, await start(deps, "a"))
    // The request reached governance but the link failed; the decision is open again.
    ceo.decisions[0].execution_status = "recorded"
    approvals.pending = [
      { id: "gapr_1", evidence: { decision_id: ceo.decisions[0].id } },
      { id: "gapr_other", evidence: null },
    ]
    ceo.linkApproval = async (id: string, _s: string, approval_id: string) => {
      const d = ceo.decisions.find((x) => x.id === id)!
      Object.assign(d, { approval_id, execution_status: "awaiting_approval" })
      return d
    }
    await runClaimedCycle(deps, await start(deps, "b"))
    expect(approvals.requests).toHaveLength(1)
    expect(ceo.decisions[0]).toMatchObject({
      approval_id: "gapr_1",
      execution_status: "awaiting_approval",
    })
  })

  it("stops writing once it lost its lease, without dead-lettering again (review L2)", async () => {
    const { deps, ceo, exceptions } = makeDeps({}, state(0, 99))
    const cycle = await start(deps)
    ceo.lease = false
    cycle.status = "dead_lettered"
    const c = await runClaimedCycle(deps, cycle)
    expect(ceo.decisions).toHaveLength(0)
    expect(c.status).toBe("dead_lettered")
    expect(exceptions.opened).toHaveLength(0)
  })

  it("does not repeat an open decision in the next cycle and mirrors approval answers", async () => {
    const { deps, ceo, approvals } = makeDeps({}, state(0, 0))
    ceo.objectives = [
      {
        key: "ops",
        version: 1,
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      },
    ]
    // Make outcome evaluation wait: the source for the decision is unavailable.
    await runClaimedCycle(deps, await start(deps, "a"))
    expect(ceo.decisions).toHaveLength(1)
    approvals.answers.gapr_1 = "revision_requested"
    const c2 = await runClaimedCycle(deps, await start(deps, "b"))
    const planner = c2.step_log.find((l) => l.step === "agent:ceo_planner")!
    expect(planner.counts).toMatchObject({ deduped: 1, recorded: 0 })
    expect(ceo.decisions).toHaveLength(1)
    expect(ceo.decisions[0].execution_status).toBe("rejected")
    expect(
      c2.step_log.find((l) => l.step === "sync_approvals")!.counts
    ).toEqual({ checked: 1, changed: 1, failed: 0 })
  })

  it("evaluates due outcomes and counts proposals", async () => {
    const { deps, ceo } = makeDeps({}, state(1, 0))
    ceo.objectives = [
      {
        key: "ops",
        version: 1,
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      },
    ]
    const c1 = await runClaimedCycle(deps, await start(deps, "a"))
    expect(
      c1.step_log.find((l) => l.step === "evaluate_outcomes")!.counts
    ).toMatchObject({ due: 0, evaluated: 0 })
    ceo.decisions[0].created_at = new Date(NOW - 2 * 86_400_000)
    const c = await runClaimedCycle(deps, await start(deps, "b"))
    const ev = c.step_log.find((l) => l.step === "evaluate_outcomes")!
    expect(ev.counts).toMatchObject({ evaluated: 1, proposals: 1 })
    expect(ceo.decisions[0].outcome).toMatchObject({
      label: "actual",
      met: false,
      observed: 1,
    })
  })

  it("stops at its step limit", async () => {
    const { deps } = makeDeps()
    const c = await runClaimedCycle(
      deps,
      await start(deps, "k", { max_steps: 2 })
    )
    expect(c).toMatchObject({
      status: "limit_reached",
      stop_reason: "max_steps",
      steps_done: 2,
    })
  })

  it("stops under pause, and DenyAllGovernance (unwired) pauses everything", async () => {
    const paused = makeDeps({
      governance: openGovernance((s) => s.agent_id === "support_triage"),
    })
    const c = await runClaimedCycle(paused.deps, await start(paused.deps))
    expect(c).toMatchObject({
      status: "paused",
      stop_reason: "paused",
      steps_done: 2,
    })
    const deny = makeDeps({ governance: DenyAllGovernance })
    const d = await runClaimedCycle(deny.deps, await start(deny.deps))
    expect(d).toMatchObject({ status: "paused", steps_done: 0 })
    expect(deny.ceo.decisions).toHaveLength(0)
  })

  it("dead-letters a failing cycle and opens a deduped exception", async () => {
    const { deps, ceo, exceptions } = makeDeps({
      readState: async () => {
        throw Object.assign(new Error("db down"), { code: "source_failed" })
      },
    })
    const c = await runClaimedCycle(deps, await start(deps))
    expect(c).toMatchObject({
      status: "dead_lettered",
      error_code: "source_failed",
      exception_id: "exc_1",
    })
    expect(exceptions.opened[0]).toMatchObject({
      kind: DEAD_LETTER_KIND,
      store_id: STORE,
      subject_type: "operating_cycle",
      subject_id: c.id,
      dedupe_key: `operating_cycle:${c.id}`,
      approval_required: false,
    })
    await openDeadLetter(deps, ceo.cycles[0])
    expect(exceptions.opened).toHaveLength(1)
  })

  it("dead-letters on a step failure with an uncoded error and keeps the log", async () => {
    const { deps, ceo } = makeDeps()
    ceo.cycleLogsSince = async () => []
    ceo.findOpenDecision = async () => {
      throw new Error("x")
    }
    const s = state(0, 99)
    deps.readState = async () => s
    const c = await runClaimedCycle(deps, await start(deps))
    expect(c.status).toBe("dead_lettered")
    expect(c.error_code).toBe("step_failed")
    expect(c.step_log.map((l) => l.step)).toEqual([
      "agent:fulfilment_monitor",
      "agent:finance_monitor",
    ])
  })

  it("keeps the cycle dead-lettered when the exception cannot be opened", async () => {
    const noPort = makeDeps({
      exceptions: null,
      readState: async () => Promise.reject(new Error("x")),
    })
    const c = await runClaimedCycle(noPort.deps, await start(noPort.deps))
    expect(c).toMatchObject({ status: "dead_lettered", exception_id: null })
    expect(noPort.warnings).toContain("dead_letter_exception_port_missing")
    const refusing = makeDeps({
      exceptions: {
        open: async () =>
          Promise.reject(
            Object.assign(new Error("bad kind"), { code: "invalid_request" })
          ),
      },
      readState: async () => Promise.reject(new Error("x")),
    })
    await runClaimedCycle(refusing.deps, await start(refusing.deps))
    expect(refusing.warnings).toContain(
      "dead_letter_exception_failed:invalid_request"
    )
  })

  it("blocks an action decision when approvals cannot be requested", async () => {
    const none = makeDeps({ approvals: null }, state(0, 0))
    none.ceo.objectives = [
      {
        key: "ops",
        version: 1,
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      },
    ]
    const c = await runClaimedCycle(none.deps, await start(none.deps))
    expect(none.ceo.decisions[0].execution_status).toBe("blocked")
    expect(c.step_log.find((l) => l.step === "sync_approvals")!.code).toBe(
      "approvals_unavailable"
    )

    const failing = makeDeps({}, state(0, 0))
    failing.ceo.objectives = none.ceo.objectives
    failing.approvals.requestApproval = async () =>
      Promise.reject(Object.assign(new Error("no"), { code: "unknown_action" }))
    await runClaimedCycle(failing.deps, await start(failing.deps))
    expect(failing.ceo.decisions[0].execution_status).toBe("blocked")
    expect(failing.warnings).toContain("approval_request_failed:unknown_action")
  })

  it("counts approval read failures without failing the cycle", async () => {
    const { deps, ceo, approvals, warnings } = makeDeps({}, state(0, 0))
    ceo.objectives = [
      {
        key: "ops",
        version: 1,
        targets: [{ metric: "orders.count_24h", op: "min", value: 3 }],
      },
    ]
    await runClaimedCycle(deps, await start(deps, "a"))
    approvals.getApproval = async () => Promise.reject(new Error("gone"))
    const c = await runClaimedCycle(deps, await start(deps, "b"))
    expect(c.status).toBe("completed")
    expect(
      c.step_log.find((l) => l.step === "sync_approvals")!.counts
    ).toMatchObject({ failed: 1 })
    expect(warnings).toContain("approval_read_failed:step_failed")
  })

  it("only an admin user or the scheduler starts a cycle; stale cycles get exceptions", async () => {
    const { deps, exceptions, ceo } = makeDeps()
    await expect(
      claimCycle(
        deps,
        { store_id: STORE, kind: "manual", idempotency_key: "x" },
        { type: "agent", id: "ceo_planner" }
      )
    ).rejects.toMatchObject({ code: "forbidden", status: 403 })
    await claimCycle(
      deps,
      { store_id: STORE, kind: "scheduled", idempotency_key: "stale" },
      { type: "system", id: "job" }
    )
    ceo.cycles[0].status = "dead_lettered"
    await claimCycle(
      deps,
      { store_id: STORE, kind: "manual", idempotency_key: "next" },
      admin
    )
    expect(exceptions.opened.map((e) => e.subject_id)).toEqual([
      ceo.cycles[0].id,
    ])
  })

  it("resolves its dependencies from the app container, failing closed", () => {
    const ceo = fakeCeo()
    const warn = jest.fn()
    const container = {
      resolve: (key: string) => {
        if (key === "commerce_ceo") return ceo
        if (key === "logger") return { warn }
        throw new Error("not registered")
      },
    }
    const d = resolveDeps(container)
    expect(d.governance).toBe(DenyAllGovernance)
    expect(d.approvals).toBeNull()
    expect(d.exceptions).toBeNull()
    expect(d.effect_mode).toBe("simulation")
    expect(typeof d.now()).toBe("number")
    d.warn("code_x")
    expect(warn).toHaveBeenCalledWith("[commerce_ceo] code_x")
    const prev = process.env.AC_ENVIRONMENT
    process.env.AC_ENVIRONMENT = "production"
    try {
      expect(resolveDeps(container).effect_mode).toBe("live")
    } finally {
      if (prev === undefined) delete process.env.AC_ENVIRONMENT
      else process.env.AC_ENVIRONMENT = prev
    }
    const gov = {
      authorize() {},
      confirm() {},
      isPaused() {},
      requestApproval() {},
      getApproval() {},
    }
    const full = resolveDeps({
      resolve: (k: string) =>
        k === "commerce_ceo"
          ? ceo
          : k === "governance"
            ? gov
            : k === "ops_exception"
              ? { open() {} }
              : undefined,
    })
    expect(full.approvals).toBe(gov)
    expect(full.exceptions).not.toBeNull()
    full.warn("silent")
  })

  it("reads state through the container readers", async () => {
    const d = resolveDeps({
      resolve: (k: string) => (k === "commerce_ceo" ? fakeCeo() : undefined),
    })
    const s = await d.readState(STORE, new Date(NOW))
    // Only the objectives source can read the fake module; the rest are not installed.
    expect(
      s.sources
        .filter((x) => x.source !== "objectives")
        .every((x) => x.status === "unavailable")
    ).toBe(true)
  })
})
