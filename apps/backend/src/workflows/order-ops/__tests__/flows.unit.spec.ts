/**
 * Order-ops flows with fake deps: lease handling, step failure bounds,
 * payment waits and exhaustion, ingest/event dedupe, sweep discovery limits.
 */
const sendDueNotices = jest.fn(async (..._a: unknown[]) => 0)
const recoverExpiredNotices = jest.fn(async (..._a: unknown[]) => 0)
jest.mock("../notices", () => ({
  sendDueNotices: (...a: unknown[]) => sendDueNotices(...a),
  recoverExpiredNotices: (...a: unknown[]) => recoverExpiredNotices(...a),
}))

import {
  advanceOrder,
  ingestOrder,
  onBusinessEvent,
  runOrderOpsSweep,
  LIMITS,
  DISCOVERY,
} from "../flows"

const NOW = new Date("2026-01-01T00:00:00Z")
const row = (over: Record<string, unknown> = {}) => ({
  order_id: "o1",
  store_id: "s1",
  status: "received",
  attempts: 0,
  ...over,
})

function makeDeps(over: Record<string, any> = {}) {
  const store = {
    acquire: jest.fn(async () => row()),
    transition: jest.fn(async (i: any) => row({ status: i.path.at(-1) })),
    release: jest.fn(async () => null),
    ensure: jest.fn(async () => ({ duplicate_event: false })),
    scheduleFromEvent: jest.fn(async () => ({ found: true, duplicate: false })),
    missingOrderIds: jest.fn(async (ids: string[]) => ids),
    listDue: jest.fn(async () => [] as string[]),
    ...over.store,
  }
  const logs: any[] = []
  const deps: any = {
    store,
    facts: {
      read: jest.fn(async () => ({
        store_id: "s1",
        payment: { verified: false, reason: "not_captured" },
      })),
    },
    openException: jest.fn(async () => true),
    recentOrderIds: jest.fn(async () => [] as string[]),
    log: (...a: unknown[]) => logs.push(a),
    now: () => NOW,
    config: { discovery_window_ms: 3_600_000, lease_ms: 1000 },
    ...over.deps,
  }
  return { deps, store, logs }
}

beforeEach(() => jest.clearAllMocks())

describe("advanceOrder", () => {
  it("returns busy when the lease is held by another worker", async () => {
    const { deps, store } = makeDeps({
      store: { acquire: jest.fn(async () => null) },
    })
    const r = await advanceOrder(deps, { order_id: "o1" })
    expect(r).toEqual({ status: "busy", reason: null })
    expect(store.release).not.toHaveBeenCalled()
  })

  it("moves an unverified received order to payment_pending then waits with backoff", async () => {
    const { deps, store } = makeDeps()
    store.transition.mockResolvedValueOnce(row({ status: "payment_pending" }))
    store.acquire
      .mockResolvedValueOnce(row())
      .mockResolvedValue(row({ status: "payment_pending" }))
    const r = await advanceOrder(deps, { order_id: "o1", owner: "w1" })
    expect(store.transition).toHaveBeenCalledWith(
      expect.objectContaining({
        expected_from: "received",
        path: ["payment_pending"],
        actor: { type: "system", id: "order_ops" },
        owner: "w1",
      })
    )
    expect(r.reason).toBe("payment_not_captured")
    const rel = (store.release.mock.calls[0] as any[])[0]
    expect(rel.wait.next_attempt_at).toBeInstanceOf(Date)
    expect(rel.wait.next_attempt_at.getTime()).toBeGreaterThan(NOW.getTime())
    expect(sendDueNotices).toHaveBeenCalledTimes(1)
  })

  it("verified payment skips straight to payment_verified", async () => {
    const { deps, store } = makeDeps()
    deps.facts.read.mockResolvedValue({
      store_id: "s1",
      payment: { verified: true },
    })
    // stop after the first move: next acquire (renew) fails -> lease_lost
    store.acquire
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(null as any)
    store.transition.mockResolvedValueOnce(row({ status: "payment_verified" }))
    const r = await advanceOrder(deps, { order_id: "o1" })
    expect(store.transition.mock.calls[0][0].path).toEqual([
      "payment_pending",
      "payment_verified",
    ])
    expect(r).toEqual({ status: "busy", reason: "lease_lost" })
    expect(deps.log).toBeDefined()
  })

  it("stops with no further steps for a status without a step", async () => {
    const { deps, store } = makeDeps({
      store: { acquire: jest.fn(async () => row({ status: "completed" })) },
    })
    const r = await advanceOrder(deps, { order_id: "o1" })
    expect(store.transition).not.toHaveBeenCalled()
    expect(r.reason).toBeNull()
  })

  it("exhausted payment retries open an exception and stop retrying", async () => {
    const { deps, store } = makeDeps({
      store: {
        acquire: jest.fn(async () =>
          row({ status: "payment_pending", attempts: LIMITS.payment.max - 1 })
        ),
      },
    })
    const r = await advanceOrder(deps, { order_id: "o1" })
    expect(r.reason).toContain("retries_exhausted")
    expect(deps.openException).toHaveBeenCalledTimes(1)
    expect(
      (store.release.mock.calls[0] as any[])[0].wait.next_attempt_at
    ).toBeNull()
  })

  it("a throwing step is counted, logged by code only, and never thrown", async () => {
    const { deps, store, logs } = makeDeps()
    deps.facts.read.mockRejectedValue(
      Object.assign(new Error("secret detail jane@example.com"), {
        code: "E_X",
      })
    )
    const r = await advanceOrder(deps, { order_id: "o1" })
    expect(r.reason).toBe("step_failed")
    expect(JSON.stringify(logs)).not.toContain("jane@example.com")
    expect((store.release.mock.calls[0] as any[])[0].wait.count).toBe(true)
  })

  it("step failure past the bound stops with retries_exhausted", async () => {
    const { deps } = makeDeps({
      store: {
        acquire: jest.fn(async () =>
          row({ attempts: LIMITS.step_failure.max - 1 })
        ),
      },
    })
    deps.facts.read.mockRejectedValue(new Error("x"))
    const r = await advanceOrder(deps, { order_id: "o1" })
    expect(r.reason).toBe("step_failed:retries_exhausted")
  })
})

describe("ingestOrder", () => {
  it("skips unknown orders and orders without a store", async () => {
    const a = makeDeps()
    a.deps.facts.read.mockResolvedValue(null)
    expect(await ingestOrder(a.deps, { order_id: "o1" })).toEqual({
      status: "skipped",
      reason: "order_not_found",
    })
    const b = makeDeps()
    b.deps.facts.read.mockResolvedValue({ store_id: null })
    expect(await ingestOrder(b.deps, { order_id: "o1" })).toEqual({
      status: "skipped",
      reason: "no_store",
    })
    expect(a.store.ensure).not.toHaveBeenCalled()
  })

  it("reports a duplicate event without advancing", async () => {
    const { deps, store } = makeDeps()
    store.ensure.mockResolvedValue({ duplicate_event: true })
    const r = await ingestOrder(deps, { order_id: "o1", event_id: "e1" })
    expect(r.status).toBe("duplicate")
    expect(store.ensure).toHaveBeenCalledWith(
      expect.objectContaining({
        event: { event_id: "e1", consumer: "order_ops" },
      })
    )
    expect(store.acquire).not.toHaveBeenCalled()
  })

  it("ensures idempotently and advances a new order", async () => {
    const { deps, store } = makeDeps()
    await ingestOrder(deps, { order_id: "o1" })
    expect(store.ensure.mock.calls[0][0].event).toBeUndefined()
    expect(store.acquire).toHaveBeenCalled()
  })
})

describe("onBusinessEvent", () => {
  const ev = (o: any = {}) => ({
    type: "ac.shipment.updated",
    event_id: "e1",
    entity: { order_id: "o1" },
    ...o,
  })
  it("ignores unknown types, bad shapes and unknown orders", async () => {
    const { deps, store } = makeDeps()
    expect(
      (await onBusinessEvent(deps, ev({ type: "other" }) as any)).reason
    ).toBe("event_type")
    expect(
      (await onBusinessEvent(deps, ev({ event_id: 5 }) as any)).reason
    ).toBe("event_shape")
    expect(
      (
        await onBusinessEvent(
          deps,
          ev({ entity: {}, correlation_id: 7 }) as any
        )
      ).reason
    ).toBe("event_shape")
    store.scheduleFromEvent.mockResolvedValueOnce({ found: false })
    expect((await onBusinessEvent(deps, ev() as any)).reason).toBe(
      "no_order_ops"
    )
    expect(store.acquire).not.toHaveBeenCalled()
  })
  it("falls back to correlation_id, dedupes, then advances", async () => {
    const { deps, store } = makeDeps()
    await onBusinessEvent(deps, ev({ entity: {}, correlation_id: "o9" }) as any)
    expect(store.scheduleFromEvent.mock.calls[0][0].order_id).toBe("o9")
    store.acquire.mockClear()
    store.scheduleFromEvent.mockResolvedValueOnce({
      found: true,
      duplicate: true,
    })
    expect((await onBusinessEvent(deps, ev() as any)).status).toBe("duplicate")
    expect(store.acquire).not.toHaveBeenCalled()
  })
})

describe("runOrderOpsSweep", () => {
  it("clamps the limit and ingests only up to it, counting skips separately", async () => {
    const { deps, store } = makeDeps()
    deps.recentOrderIds.mockResolvedValue(["a", "b", "c", "d"])
    deps.facts.read.mockImplementation(async (id: string) =>
      id === "a" ? null : { store_id: "s1", payment: { verified: false } }
    )
    store.listDue.mockResolvedValue(["x"])
    const r = await runOrderOpsSweep(deps, { limit: 2 })
    expect(r.discovered).toBe(2)
    expect(store.ensure).toHaveBeenCalledTimes(2)
    expect(r.advanced + r.busy).toBe(1)
    expect(store.listDue).toHaveBeenCalledWith({ limit: 2 })
    await runOrderOpsSweep(deps, { limit: 0 })
    expect(store.listDue).toHaveBeenLastCalledWith({ limit: 1 })
    await runOrderOpsSweep(deps, { limit: 9999 })
    expect(store.listDue).toHaveBeenLastCalledWith({ limit: 200 })
  })

  it("counts busy orders and pages discovery until a short page", async () => {
    const { deps, store } = makeDeps({
      store: { acquire: jest.fn(async () => null) },
    })
    store.listDue.mockResolvedValue(["x", "y"])
    const r = await runOrderOpsSweep(deps, {})
    expect(r.busy).toBe(2)
    expect(r.advanced).toBe(0)
    expect(deps.recentOrderIds).toHaveBeenCalledTimes(1)
    expect(deps.recentOrderIds.mock.calls[0][1]).toEqual({
      skip: 0,
      take: DISCOVERY.page,
    })
  })

  it("logs a truncated window after max_pages of full pages", async () => {
    const { deps, store, logs } = makeDeps()
    store.missingOrderIds.mockResolvedValue([])
    deps.recentOrderIds.mockResolvedValue(new Array(DISCOVERY.page).fill("a"))
    await runOrderOpsSweep(deps, {})
    expect(deps.recentOrderIds).toHaveBeenCalledTimes(DISCOVERY.max_pages)
    expect(logs.some((l) => l[1] === "discovery.window_truncated")).toBe(true)
  })
})
