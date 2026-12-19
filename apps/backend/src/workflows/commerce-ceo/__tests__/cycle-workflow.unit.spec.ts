import { asValue } from "@medusajs/framework/awilix"
import { createMedusaContainer } from "@medusajs/framework/utils"
import { CommerceCeoError } from "../../../lib/commerce-ceo/errors"
import { EXCEPTION_PORT_KEY } from "../../../lib/ops/exception-port"
import { COMMERCE_CEO_MODULE } from "../../../modules/commerce-ceo"
import { runOperatingCycle } from "../workflow"

/**
 * AG-015-11: runs the operating-cycle workflow itself (claim step, run step
 * and the claim step's compensation) on the in-memory workflow engine with a
 * fake module service.
 */

const last = <T>(a: T[]): T => a[a.length - 1]
const STORE = "acstore_wf"
const ADMIN = { type: "admin" as const, id: "user_admin" }
const INPUT = {
  store_id: STORE,
  kind: "scheduled",
  idempotency_key: "k1",
} as never

const cycle = (over: Record<string, unknown> = {}) => ({
  id: "cyc_1",
  store_id: STORE,
  status: "running",
  exception_id: null,
  error_code: null,
  steps_done: 0,
  stop_reason: null,
  ...over,
})

function setup(over: Record<string, unknown> = {}, withExceptions = true) {
  const dead: unknown[][] = []
  const opened: Record<string, unknown>[] = []
  const linked: unknown[][] = []
  const ceo = {
    claimCycle: async () => ({ cycle: cycle(), created: true, stale: [] }),
    deadLetterCycle: async (...a: unknown[]) => {
      dead.push(a)
      return cycle({ status: "dead_lettered" })
    },
    linkCycleException: async (...a: unknown[]) => {
      linked.push(a)
    },
    // The run step fails: every read the cycle needs is missing.
    listObjectives: async () => {
      throw new Error("db down")
    },
    ...over,
  }
  const map: Record<string, unknown> = {
    [COMMERCE_CEO_MODULE]: ceo,
    ...(withExceptions
      ? {
          [EXCEPTION_PORT_KEY]: {
            open: async (e: Record<string, unknown>) => {
              opened.push(e)
              return { id: "exc_1", created: true }
            },
          },
        }
      : {}),
  }
  const container = createMedusaContainer()
  for (const [k, v] of Object.entries(map)) container.register(k, asValue(v))
  return { container, dead, opened, linked }
}

describe("runOperatingCycle (workflow engine)", () => {
  it("refuses a non-admin, non-system actor with a coded 403", async () => {
    const s = setup()
    await expect(
      runOperatingCycle(s.container, INPUT, { type: "agent", id: "a" } as never)
    ).rejects.toMatchObject({ code: "forbidden", status: 403 })
    await expect(
      runOperatingCycle(s.container, INPUT, { type: "agent", id: "a" } as never)
    ).rejects.toBeInstanceOf(CommerceCeoError)
    expect(s.dead).toHaveLength(0)
  })

  it("returns the earlier cycle of the key without running it again", async () => {
    const s = setup({
      claimCycle: async () => ({
        cycle: cycle({ status: "completed" }),
        created: false,
        stale: [],
      }),
    })
    const out = await runOperatingCycle(s.container, INPUT, ADMIN)
    expect(out.created).toBe(false)
    expect(out.cycle.status).toBe("completed")
  })

  it("does not run a claimed cycle that is not in the running state", async () => {
    const s = setup({
      claimCycle: async () => ({
        cycle: cycle({ status: "completed" }),
        created: true,
        stale: [],
      }),
    })
    const out = await runOperatingCycle(s.container, INPUT, ADMIN)
    expect(out).toMatchObject({ created: true })
    expect(out.cycle.status).toBe("completed")
  })

  it("opens a dead-letter exception for stale cycles found while claiming", async () => {
    const s = setup({
      claimCycle: async () => ({
        cycle: cycle({ status: "completed" }),
        created: true,
        stale: [cycle({ id: "cyc_old", status: "dead_lettered" })],
      }),
    })
    await runOperatingCycle(s.container, INPUT, ADMIN)
    expect(s.opened).toHaveLength(1)
    expect(s.opened[0]).toMatchObject({
      subject_id: "cyc_old",
      subject_type: "operating_cycle",
      store_id: STORE,
    })
    expect(s.linked[0]).toEqual(["cyc_old", STORE, "exc_1"])
  })

  it("compensation: when the run step itself fails, the claimed cycle is dead-lettered again and its exception opened", async () => {
    // listObjectives throws (the run records the dead letter itself), then
    // getCycle is missing, so the step fails after that: the claim step's
    // compensation must leave no cycle running.
    const s = setup()
    await expect(
      runOperatingCycle(s.container, INPUT, ADMIN)
    ).rejects.toMatchObject({ message: expect.stringContaining("getCycle") })
    expect(s.dead.length).toBe(2)
    expect(last(s.dead)).toEqual(["cyc_1", STORE, "workflow_failed", []])
    expect(s.opened.length).toBeGreaterThanOrEqual(1)
    expect(s.opened[0]).toMatchObject({ subject_id: "cyc_1", store_id: STORE })
  })

  it("compensation without an exception port still dead-letters", async () => {
    const s = setup({}, false)
    await expect(
      runOperatingCycle(s.container, INPUT, ADMIN)
    ).rejects.toMatchObject({ message: expect.stringContaining("getCycle") })
    expect(s.opened).toHaveLength(0)
    expect(last(s.dead)).toEqual(["cyc_1", STORE, "workflow_failed", []])
  })

  // B141-04: the claim step's only side effect after the insert is opening
  // stale dead letters. A failing exception port must not fail the claim
  // step (its own compensation never runs), or the new cycle stays running.
  it("a failing exception port for a stale cycle does not fail the claim step", async () => {
    const s = setup({
      claimCycle: async () => ({
        cycle: cycle({ status: "completed" }),
        created: true,
        stale: [cycle({ id: "cyc_old", status: "dead_lettered" })],
      }),
    })
    s.container.register(
      EXCEPTION_PORT_KEY,
      asValue({
        open: async () => {
          throw new Error("port down")
        },
      })
    )
    const out = await runOperatingCycle(s.container, INPUT, ADMIN)
    expect(out).toMatchObject({ created: true })
    expect(s.dead).toHaveLength(0)
  })
})
