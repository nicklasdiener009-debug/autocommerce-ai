import {
  PHASE_A_ADVERSARIAL,
  PHASE_A_STEPS,
  PHASE_B_STEPS,
  SimulationRecorder,
  assertEvidenceSafe,
  defineSteps,
  labelFor,
  renderReport,
} from ".."

describe("simulation labels", () => {
  it("a step with any external stand-in is simulated; synthetic data alone is real-local", () => {
    expect(labelFor([])).toBe("real-local")
    expect(labelFor(["synthetic-data"])).toBe("real-local")
    expect(labelFor(["synthetic-data", "simulation-supplier"])).toBe(
      "simulated"
    )
    expect(labelFor(["stripe-fixture"])).toBe("simulated")
    expect(labelFor(["memory-mail"])).toBe("simulated")
  })

  it("derives labels, marks blocked steps todo and refuses bad or duplicate ids", () => {
    const [a, b] = defineSteps([
      { id: "A-01", ref: "1", title: "x", stand_ins: ["stripe-fixture"] },
      {
        id: "A-02",
        ref: "2",
        title: "y",
        stand_ins: [],
        blocked_by: "AG-000",
      },
    ])
    expect([a.label, b.label]).toEqual(["simulated", "todo"])
    expect(() =>
      defineSteps([{ id: "a1", ref: "", title: "", stand_ins: [] }])
    ).toThrow("bad step id")
    expect(() =>
      defineSteps([
        { id: "A-01", ref: "", title: "", stand_ins: [] },
        { id: "A-01", ref: "", title: "", stand_ins: [] },
      ])
    ).toThrow("duplicate step")
  })

  it("phase A covers owner prompt 26 steps 1-13 in order and only the refund steps are todo", () => {
    expect(PHASE_A_STEPS.map((s) => s.ref)).toEqual(
      Array.from({ length: 13 }, (_, i) => `26.${i + 1}`)
    )
    expect(
      [...PHASE_A_STEPS, ...PHASE_A_ADVERSARIAL]
        .filter((s) => s.label === "todo")
        .map((s) => s.id)
    ).toEqual(["A-12", "X-05"])
    // Every step that touches the supplier is labelled simulated.
    for (const s of [...PHASE_A_STEPS, ...PHASE_A_ADVERSARIAL])
      if (s.stand_ins.includes("simulation-supplier") && !s.blocked_by)
        expect([s.id, s.label]).toEqual([s.id, "simulated"])
  })
})

describe("simulation recorder and report", () => {
  const steps = defineSteps([
    {
      id: "A-01",
      ref: "26.1",
      title: "ok | pipe",
      stand_ins: ["synthetic-data"],
    },
    { id: "A-02", ref: "26.2", title: "fails", stand_ins: ["stripe-fixture"] },
    { id: "A-03", ref: "26.3", title: "never", stand_ins: [] },
    {
      id: "A-04",
      ref: "26.4",
      title: "later",
      stand_ins: [],
      blocked_by: "AG-X",
    },
  ])

  it("records results, timings and evidence and renders every step with its label", async () => {
    let t = 1_000
    const rec = new SimulationRecorder("Phase A", steps, () => (t += 5))
    await rec.run("A-01", async (ev) => ev("order order_1 paid,   2 lines"))
    await expect(
      rec.run("A-02", async () => {
        throw new Error("boom\nstack")
      })
    ).rejects.toThrow("boom")
    await expect(rec.run("A-04", async () => {})).rejects.toThrow("todo")
    expect(() => rec.addEvidence("Z-99", "x")).toThrow("unknown step")
    expect(rec.summary()).toEqual({
      passed: 1,
      failed: 1,
      todo: 1,
      not_reached: 1,
    })
    const [first, second] = rec.list()
    expect(first).toMatchObject({
      result: "passed",
      duration_ms: 5,
      evidence: ["order order_1 paid, 2 lines"],
    })
    expect(second).toMatchObject({ result: "failed", error: "boom" })
    const md = renderReport([rec], {
      run_at: "2026-12-11T00:00:00.000Z",
      base: "abc1234",
      command: "pnpm x",
      environment: "test",
    })
    expect(md).toContain("Status: run output")
    expect(md).toContain("Passed 1, failed 1, todo 1, not reached 1.")
    expect(md).toContain(
      "| A-01 | 26.1 | ok \\| pipe | real-local | synthetic-data | PASSED | 5 |"
    )
    expect(md).toContain(
      "| A-02 | 26.2 | fails | simulated | stripe-fixture | FAILED |"
    )
    expect(md).toContain(
      "| A-03 | 26.3 | never | real-local |  | NOT REACHED |  |"
    )
    expect(md).toContain(
      "| A-04 | 26.4 | later | todo |  | TODO (not run) |  |"
    )
    expect(md).toContain("  - blocked by: AG-X")
    expect(md).toContain("  - error: boom")
  })

  it("refuses evidence that looks like an e-mail address or a phone number", () => {
    expect(() => assertEvidenceSafe("mail guest@example.com")).toThrow(
      "personal data"
    )
    expect(() => assertEvidenceSafe("call +31 20 123 4567")).toThrow(
      "personal data"
    )
    expect(assertEvidenceSafe("tracking SIM123456789 order_01ABC")).toBe(
      "tracking SIM123456789 order_01ABC"
    )
    expect(assertEvidenceSafe("x".repeat(400))).toHaveLength(300)
    const rec = new SimulationRecorder("P", steps)
    return expect(
      rec.run("A-01", async () => {
        throw new Error("leaked guest@example.com")
      })
    ).rejects.toThrow("personal data")
  })

  it("renders findings with what this run observed and refuses personal data in them", () => {
    const meta = { run_at: "t", base: "b", command: "c", environment: "e" }
    const f = (reproduced: boolean | null, text = "cancel   keeps money") => ({
      id: "F-01",
      severity: "high" as const,
      owner: "x | y",
      text,
      reproduced,
    })
    expect(renderReport([], meta)).not.toContain("Findings")
    const md = renderReport([], meta, [f(true), f(false), f(null)])
    expect(md).toContain("## Findings for the lead")
    expect(md).toContain(
      "- **F-01** (high, x \\| y; reproduced in this run): cancel keeps money"
    )
    expect(md).toContain("NOT reproduced in this run (may be fixed)")
    expect(md).toContain("not probed in this run")
    expect(() => renderReport([], meta, [f(true, "a@b.example")])).toThrow(
      "personal data"
    )
  })

  it("phase B has 15 unique steps, none static todo; markTodo shows a missing module as todo", () => {
    expect(PHASE_B_STEPS).toHaveLength(15)
    expect(PHASE_B_STEPS.filter((s) => s.label === "todo")).toEqual([])
    for (const s of PHASE_B_STEPS)
      if (s.stand_ins.some((x) => x !== "synthetic-data"))
        expect(s.label).toBe("simulated")
    const rec = new SimulationRecorder("b", PHASE_B_STEPS)
    rec.markTodo("B-01", "blocked: module missing")
    expect(rec.summary()).toMatchObject({ todo: 1, not_reached: 14 })
    expect(rec.list()[0].result).toBe("todo")
  })
})
