import { offerPort } from "../wiring"

type Decision = "accept" | "reject"

function alert(decision: Decision) {
  return {
    id: "spal_test",
    supplier_id: "acme-test",
    external_variant_id: "ACME-P1-S",
    type: "cost_increase",
    status: "acknowledged",
    pending: {
      currency: "EUR",
      amount_minor: "1250",
      cost_includes_vat: false,
      rrp_currency: null,
      rrp_amount_minor: null,
      source_updated_at: null,
      source_sequence: null,
      order_at: null,
      observed_at: "2026-12-01T10:00:00.000Z",
      run_id: "ssrun_test",
    },
    old_currency: "EUR",
    old_amount_minor: "1000",
    new_currency: "EUR",
    new_amount_minor: "1250",
    change_bp: "2500",
    code: null,
    run_id: "ssrun_test",
    resolution: decision === "accept" ? "accepted" : "rejected",
    acknowledged_at: new Date("2026-12-01T10:01:00.000Z"),
    acknowledged_by: "usr_test",
    created_at: new Date("2026-12-01T10:00:00.000Z"),
  }
}

function offer(amount: string) {
  return {
    id: "spo_test",
    supplier_id: "acme-test",
    external_variant_id: "ACME-P1-S",
    variant_id: "variant_test",
    product_id: "product_test",
    stock_state: null,
    stock_quantity: null,
    stock_stale: false,
    cost_currency: "EUR",
    cost_amount_minor: amount,
    cost_includes_vat: false,
    cost_status: "valid",
    rrp_currency: null,
    rrp_amount_minor: null,
  }
}

describe("offerPort acknowledged alert view", () => {
  it.each([
    ["accept", "1250"],
    ["reject", "1000"],
  ] as const)(
    "reports the actual current cost after %s",
    async (decision, expectedAmount) => {
      const currentOffer = offer("1000")
      const svc = {
        async listSupplierOffers() {
          return [currentOffer]
        },
        async listSupplierPriceAlerts() {
          return [alert(decision)]
        },
        async listSupplierCostHistories() {
          return []
        },
      }
      const services = async () => ({
        cost: {
          async acknowledgeAlert(
            _id: string,
            choice: Decision,
            _actor: string
          ) {
            if (choice === "accept") currentOffer.cost_amount_minor = "1250"
          },
        },
      })
      const port = offerPort(svc as any, services as any)

      const result = await port.acknowledgePriceAlert(
        "spal_test",
        decision,
        "usr_test"
      )

      expect(result?.current_cost).toEqual({
        currency: "EUR",
        amount_minor: expectedAmount,
      })
      const listed = await port.listPriceAlerts({
        status: "acknowledged",
        take: 25,
      })
      expect(listed[0].current_cost).toEqual({
        currency: "EUR",
        amount_minor: expectedAmount,
      })
    }
  )
})
