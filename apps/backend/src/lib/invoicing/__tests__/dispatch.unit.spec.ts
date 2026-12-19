import { withDispatchCountries } from "../dispatch"

/** B178-02: shared by the OSS job and the accountant export. */
describe("withDispatchCountries", () => {
  const countries = new Map([
    ["sup_de", "DE"],
    ["sup_fr", "FR"],
  ])
  const traces: Record<string, any> = {
    o1: {
      supplier_orders: [
        {
          supplier_id: "sup_de",
          status: "placed",
          items: [{ order_line_id: "l1" }],
        },
        {
          supplier_id: "sup_x",
          status: "placed",
          items: [{ order_line_id: "l2" }],
        },
        {
          supplier_id: "sup_fr",
          status: "cancelled",
          items: [{ order_line_id: "l3" }],
        },
      ],
    },
  }
  const reads: string[] = []
  const svc = {
    getTrace: async (order_id: string) => {
      reads.push(order_id)
      if (!traces[order_id])
        throw Object.assign(new Error("nf"), { status: 404 })
      return traces[order_id]
    },
  }
  const doc = (
    order_id: string,
    series: "invoice" | "credit_note",
    lines: string[]
  ) => ({
    series,
    order_id,
    document: {
      lines: [
        ...lines.map((l) => ({ kind: "item", order_line_id: l })),
        { kind: "shipping" },
      ],
    },
  })

  it("maps item lines, ignores cancelled supplier orders, reads each order once", async () => {
    reads.length = 0
    const out = await withDispatchCountries(
      [
        doc("o1", "invoice", ["l1", "l2", "l3"]),
        doc("o1", "credit_note", []),
        doc("o2", "invoice", ["l9"]),
      ],
      "sc_a",
      svc,
      countries
    )
    expect(out[0].dispatch_countries).toEqual(["DE", null, null])
    expect(out[1].dispatch_countries).toEqual(["DE", null])
    // No supplier order (404): own stock, left unchanged.
    expect(out[2].dispatch_countries).toBeUndefined()
    expect(reads).toEqual(["o1", "o2"])
  })

  it("other trace errors propagate (never silently own stock)", async () => {
    const bad = {
      getTrace: async () => {
        throw new Error("db down")
      },
    }
    await expect(
      withDispatchCountries(
        [doc("o1", "invoice", ["l1"])],
        "sc_a",
        bad,
        countries
      )
    ).rejects.toThrow("db down")
  })
})
