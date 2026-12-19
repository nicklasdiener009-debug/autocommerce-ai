import {
  BULK_STATUSES,
  bulkApplyRequest,
  bulkPreviewRequest,
  isBlocked,
  statusColor,
  statusKey,
  type BulkRow,
} from "../ac-bulk-prices"
import en from "../../i18n/json/en.json"

const row = (over: Partial<BulkRow>): BulkRow => ({
  line: 1,
  sku: "A-1",
  variant_id: "variant_1",
  current_minor: 1000,
  new_minor: 1295,
  margin_bp: 2500,
  floor_bp: 2000,
  status: "pass",
  code: null,
  ...over,
})

describe("bulk price screen helpers (B148-05)", () => {
  it("preview posts the pasted text to the store's preview route", () => {
    expect(bulkPreviewRequest("acstore_1", "A-1,12.95")).toEqual({
      method: "POST",
      path: "/admin/ac/stores/acstore_1/prices/bulk/preview",
      body: { text: "A-1,12.95" },
    })
  })

  it("apply sends only the passing rows, prices in euro; nothing passing = no request", () => {
    const req = bulkApplyRequest("acstore_1", {
      rows: [
        row({}),
        row({ line: 2, sku: "B-2", status: "below_margin_floor" }),
        row({ line: 3, sku: "C-3", status: "unchanged" }),
        row({ line: 4, sku: "D-4", new_minor: 700 }),
      ],
      summary: { total: 4, passing: 2 },
    })
    expect(req).toEqual({
      method: "POST",
      path: "/admin/ac/stores/acstore_1/prices/bulk/apply",
      body: {
        rows: [
          { sku: "A-1", price: "12.95" },
          { sku: "D-4", price: "7.00" },
        ],
      },
    })
    expect(
      bulkApplyRequest("acstore_1", {
        rows: [row({ status: "cost_data_missing" })],
        summary: { total: 1, passing: 0 },
      })
    ).toBeNull()
    expect(bulkApplyRequest("acstore_1", null)).toBeNull()
  })

  it("highlights every row that would not be applied", () => {
    expect(BULK_STATUSES.filter(isBlocked)).toEqual([
      "below_margin_floor",
      "cost_data_missing",
      "approval_required",
      "unknown_sku",
      "invalid_sku",
      "invalid_price",
      "duplicate_sku",
    ])
    expect(statusColor("pass")).toBe("green")
    expect(statusColor("unchanged")).toBe("grey")
    expect(statusColor("below_margin_floor")).toBe("red")
  })

  it("every status has a text", () => {
    const status = (en as any).acControl.bulkPrices.status
    for (const s of [...BULK_STATUSES, "unknown"])
      expect(status[s]).toBeTruthy()
    expect(statusKey("weird")).toBe("acControl.bulkPrices.status.unknown")
  })
})
