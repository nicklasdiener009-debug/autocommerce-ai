import {
  approvalState,
  deriveRows,
  failureLines,
  minMarginBp,
  nextStep,
  type EventRow,
  type PackageRow,
  type RunRow,
} from "../ac-launch"
import { actions, reads } from "../ac-requests"

const run = (o: Partial<RunRow>): RunRow => ({
  id: "r1",
  link_id: "l1",
  product_id: "p1",
  store_id: "s1",
  effective_status: "passed",
  started_at: "2026-12-01T10:00:00Z",
  finished_at: "2026-12-01T10:01:00Z",
  ...o,
})
const pkg = (o: Partial<PackageRow> = {}): PackageRow => ({
  id: "k1",
  link_id: "l1",
  product_id: "p1",
  store_id: "s1",
  validation_run_id: "r1",
  prices: [
    {
      variant_id: "v1",
      market: "nl",
      amount: "2995",
      currency: "eur",
      margin_bp: 3400,
    },
    {
      variant_id: "v2",
      market: "nl",
      amount: "3995",
      currency: "eur",
      margin_bp: 2100,
    },
  ],
  readiness: [{ check_id: "stock_fresh", status: "ready", reason: null }],
  created_at: "2026-12-01T11:00:00Z",
  ...o,
})
const ev = (o: Partial<EventRow>): EventRow => ({
  id: "e1",
  link_id: "l1",
  product_id: "p1",
  store_id: "s1",
  kind: "publish",
  status: "applied",
  after: { store: { linked: true } },
  created_at: "2026-12-01T12:00:00Z",
  ...o,
})
// Like the real translator: an unknown key comes back as the key.
const t = (key: string, vars: Record<string, string> = {}) => {
  const texts: Record<string, string> = {
    "acControl.contentGate.weight_missing": "The weight is missing ({{field}})",
    "acControl.launch.readiness.shipping_option":
      "Shipping option missing ({{reason}})",
  }
  const s = texts[key]
  return s ? s.replace(/{{(\w+)}}/g, (_m, k) => vars[k] ?? "") : key
}

describe("launch rows", () => {
  it("one row per product from runs, packages and events, newest activity first", () => {
    const rows = deriveRows(
      [
        run({}),
        run({
          id: "r9",
          link_id: "l2",
          product_id: "p2",
          finished_at: "2026-12-02T00:00:00Z",
        }),
      ],
      [pkg()],
      []
    )
    expect(rows.map((r) => r.link_id)).toEqual(["l2", "l1"])
    expect(rows[1].pkg?.id).toBe("k1")
  })

  it("a candidate with no run, package or event is a row that needs validation", () => {
    const rows = deriveRows(
      [],
      [],
      [],
      [{ link_id: "l9", product_id: "p9", lifecycle_state: 4 }]
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      link_id: "l9",
      product_id: "p9",
      run: null,
      live: false,
    })
    expect(nextStep(rows[0])).toBe("validate")
    // a candidate that already has a run is one row, not two
    expect(
      deriveRows(
        [run({})],
        [],
        [],
        [{ link_id: "l1", product_id: "p1", lifecycle_state: 5 }]
      )
    ).toHaveLength(1)
  })

  it("an unfinished run is not a validation result", () => {
    const rows = deriveRows(
      [run({ finished_at: null, effective_status: "pending" })],
      [],
      []
    )
    expect(rows).toEqual([])
  })

  it("live follows the latest applied event; a failed event never changes it", () => {
    const live = deriveRows([run({})], [pkg()], [ev({})])[0]
    expect(live.live).toBe(true)
    const down = deriveRows(
      [run({})],
      [pkg()],
      [
        ev({
          id: "e2",
          kind: "unpublish",
          after: { store: { linked: false } },
          created_at: "2026-12-01T13:00:00Z",
        }),
        ev({}),
      ]
    )[0]
    expect(down.live).toBe(false)
    const failed = deriveRows(
      [run({})],
      [pkg()],
      [
        ev({
          id: "e3",
          kind: "unpublish",
          status: "failed",
          after: null,
          created_at: "2026-12-01T14:00:00Z",
        }),
        ev({}),
      ]
    )[0]
    expect(failed.live).toBe(true)
    expect(failed.pending).toBe(false)
  })

  it("a pending event shows as publishing", () => {
    const r = deriveRows(
      [run({})],
      [pkg()],
      [ev({ status: "pending", after: null })]
    )[0]
    expect(r.pending).toBe(true)
    expect(nextStep(r)).toBe("pending")
  })
})

describe("next step and margin", () => {
  it("walks validate, package, readiness, approvals, live", () => {
    expect(
      nextStep(deriveRows([run({ effective_status: "failed" })], [], [])[0])
    ).toBe("validate")
    expect(nextStep(deriveRows([run({})], [], [])[0])).toBe("build_package")
    // a package of an older run is stale
    expect(nextStep(deriveRows([run({ id: "r2" })], [pkg()], [])[0])).toBe(
      "build_package"
    )
    const notReady = pkg({
      readiness: [
        { check_id: "shipping_option", status: "unknown", reason: "x" },
      ],
    })
    expect(nextStep(deriveRows([run({})], [notReady], [])[0])).toBe(
      "fix_readiness"
    )
    expect(nextStep(deriveRows([run({})], [pkg()], [])[0])).toBe(
      "approve_and_publish"
    )
    expect(nextStep(deriveRows([run({})], [pkg()], [ev({})])[0])).toBe("live")
  })

  it("lowest margin of the package", () => {
    expect(minMarginBp(pkg())).toBe(2100)
    expect(minMarginBp(null)).toBeNull()
    expect(minMarginBp(pkg({ prices: [] }))).toBeNull()
  })

  it("approval state: approved beats pending; rejected counts as none", () => {
    expect(approvalState([{ id: "a1", decision: "rejected" }])).toEqual({
      state: "none",
      id: null,
    })
    expect(
      approvalState([
        { id: "a2", decision: "pending" },
        { id: "a1", decision: "approved" },
      ])
    ).toEqual({ state: "approved", id: "a1" })
    expect(approvalState([{ id: "a2", decision: "pending" }])).toEqual({
      state: "pending",
      id: "a2",
    })
  })
})

describe("refusal lines", () => {
  it("content gate reasons come from the AG-007-22 helper", () => {
    const lines = failureLines(
      "content_gate_failed",
      {
        code: "content_gate_failed",
        reasons: [
          { code: "weight_missing", field: "variant:v1" },
          { code: "brand_new_code" },
        ],
      },
      t
    )
    expect(lines).toEqual([
      "The weight is missing (variant:v1)",
      "brand_new_code",
    ])
  })

  it("not_ready lists only checks that are not ready; reasons without text show the code", () => {
    const lines = failureLines(
      "not_ready",
      {
        readiness: [
          { check_id: "stock_fresh", status: "ready", reason: null },
          {
            check_id: "shipping_option",
            status: "not_ready",
            reason: "shipping_option_missing",
          },
          {
            check_id: "store_setup",
            status: "unknown",
            reason: "setup_unknown",
          },
        ],
        reasons: ["run_failed"],
      },
      t
    )
    expect(lines).toEqual([
      "Shipping option missing (shipping_option_missing)",
      "store_setup: setup_unknown",
      "run_failed",
    ])
  })

  it("nothing to say without a body or known fields", () => {
    expect(failureLines("x", undefined, t)).toEqual([])
    expect(failureLines("x", { code: "x" }, t)).toEqual([])
  })
})

describe("launch requests use existing routes and always carry the store", () => {
  it("reads", () => {
    expect(reads.launchRuns("s1")).toMatchObject({
      path: "/admin/ac/validation/runs",
      query: { store_id: "s1" },
    })
    expect(reads.launchPackages("s1").path).toBe("/admin/ac/launch/packages")
    expect(reads.launchEvents("s1").path).toBe("/admin/ac/launch/events")
    expect(reads.launchCandidates("s1", 50)).toMatchObject({
      path: "/admin/ac/launch/candidates",
      query: { store_id: "s1", offset: 50 },
    })
    expect(reads.eligibility("s1", "l1")).toMatchObject({
      path: "/admin/ac/validation/links/l1",
      query: { store_id: "s1" },
    })
    expect(
      reads.packageApprovals("publication", "p1", "s1").query
    ).toMatchObject({
      subject_type: "publication",
      subject_id: "p1",
      store_id: "s1",
    })
  })
  it("actions", () => {
    expect(actions.validateLink("s1", "l1").body).toEqual({
      link_id: "l1",
      store_id: "s1",
    })
    expect(actions.requestPackageApproval("s1", "k1", "launch")).toMatchObject({
      path: "/admin/ac/launch/packages/k1/approvals",
      body: { subject_type: "launch", store_id: "s1" },
    })
    expect(actions.publishPackage("s1", "k1", "a1").body).toEqual({
      package_id: "k1",
      approval_id: "a1",
      store_id: "s1",
    })
    expect(actions.unpublishLink("s1", "l1")).toMatchObject({
      method: "POST",
      path: "/admin/ac/launch/unpublish",
    })
    expect(() => actions.buildPackage("s1", "../x")).not.toThrow()
    expect(() => actions.acceptPackage("s1", "../x", "a")).toThrow()
  })
})
