import { findProhibited } from "../../support/draft"
import {
  detectLateShipments,
  lateShipmentSlaDays,
  renderDelayMail,
  type LateInput,
} from "../late-shipment"

const NOW = new Date("2026-12-12T12:00:00Z")
const row = (o: Partial<LateInput> = {}): LateInput => ({
  supplier_order_id: "so1",
  order_id: "o1",
  store_id: "sc_a",
  status: "accepted",
  accepted_at: "2026-12-01T12:00:00Z",
  shipments: 0,
  language: "nl",
  ...o,
})

describe("detectLateShipments", () => {
  it("flags unshipped accepted orders past the SLA, with days late", () => {
    const r = detectLateShipments([row()], NOW, 5)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({
      days_late: 6,
      dedupe_key: "late_shipment:so1",
      exception: { code: "supplier_late_shipment" },
    })
  })
  it("boundary: exactly at the SLA counts, one minute before does not", () => {
    expect(
      detectLateShipments(
        [row({ accepted_at: "2026-12-07T12:00:00Z" })],
        NOW,
        5
      )
    ).toHaveLength(1)
    expect(
      detectLateShipments(
        [row({ accepted_at: "2026-12-07T12:01:00Z" })],
        NOW,
        5
      )
    ).toHaveLength(0)
  })
  it("skips shipped, dead, unaccepted and invalid rows", () => {
    const rows = [
      row({ supplier_order_id: "a", shipments: 1 }),
      row({ supplier_order_id: "b", status: "cancelled" }),
      row({ supplier_order_id: "c", status: "rejected" }),
      row({ supplier_order_id: "d", accepted_at: null }),
      row({ supplier_order_id: "e", accepted_at: "garbage" }),
    ]
    expect(detectLateShipments(rows, NOW, 5)).toEqual([])
  })
  it("is deterministic and idempotent", () => {
    const rows = [
      row({ supplier_order_id: "z" }),
      row({ supplier_order_id: "a" }),
    ]
    expect(detectLateShipments(rows, NOW, 5)).toEqual(
      detectLateShipments(rows, NOW, 5)
    )
    expect(
      detectLateShipments(rows, NOW, 5).map((x) => x.supplier_order_id)
    ).toEqual(["a", "z"])
  })
  it("SLA env is bounded with default 5", () => {
    expect(lateShipmentSlaDays({})).toBe(5)
    expect(lateShipmentSlaDays({ LATE_SHIPMENT_SLA_DAYS: "7" })).toBe(7)
    expect(lateShipmentSlaDays({ LATE_SHIPMENT_SLA_DAYS: "0" })).toBe(5)
    expect(lateShipmentSlaDays({ LATE_SHIPMENT_SLA_DAYS: "99" })).toBe(5)
  })
})

describe("delay mail", () => {
  it.each(["nl", "de", "en"] as const)(
    "%s: snapshot, no promise, informal",
    (l) => {
      const m = renderDelayMail(l, "order_01")
      expect(findProhibited(m.text)).toEqual([])
      expect(m.text).toContain("order_01")
      if (l === "de") expect(m.text).not.toMatch(/\b(Sie|Ihre[nrms]?|Ihr)\b/)
      expect({ subject: m.subject, text: m.text }).toMatchSnapshot()
    }
  )
  it("rejects a hostile order reference", () => {
    expect(() => renderDelayMail("nl", "x\nBcc: a@b.c")).toThrow()
  })
})
