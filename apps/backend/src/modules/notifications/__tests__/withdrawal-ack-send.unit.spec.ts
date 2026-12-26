import { sendWithdrawalAck } from "../customer-container"

/**
 * B162-04a / B168-10: send path of the withdrawal acknowledgement. Fakes only;
 * asserts what is sent, skipped, paused or failed. Never throws.
 */

const input = {
  store_id: "sc_1",
  order_id: "order_1",
  display_id: 1001,
  address: "buyer@example.com",
  locale: "de-DE" as const,
  name: "Erika Muster",
  received_at: "2026-12-19T05:00:00.000Z",
  items: ["Lamp x1"],
}

function setup(
  over: {
    paused?: boolean
    status?: string
    createThrows?: boolean
    noLogger?: boolean
  } = {}
) {
  const sent: any[] = []
  const warns: string[] = []
  const c = {
    resolve: (k: string) => {
      if (k === "logger") {
        if (over.noLogger) throw new Error("no logger")
        return { warn: (m: string) => warns.push(m) }
      }
      if (k === "notification")
        return {
          createNotifications: async (m: any) => {
            sent.push(m)
            if (over.createThrows) throw new Error("smtp down")
            return { status: over.status ?? "success" }
          },
        }
      if (/governance/i.test(k))
        return {
          authorize: async () => ({ decision: "deny" }),
          confirm: async () => undefined,
          isPaused: async () => over.paused ?? false,
        }
      throw new Error(`unresolved ${k}`)
    },
  } as any
  return { c, sent, warns }
}

describe("sendWithdrawalAck", () => {
  it("sends once per order and receipt time with a hashed idempotency key", async () => {
    const { c, sent, warns } = setup()
    expect(await sendWithdrawalAck(c, input)).toBe("sent")
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      to: "buyer@example.com",
      channel: "email",
      template: "withdrawal-received",
    })
    expect(sent[0].idempotency_key).toMatch(
      /^withdrawal-received:order_1:[0-9a-f]{16}$/
    )
    expect(sent[0].data.withdrawal).toMatchObject({
      name: "Erika Muster",
      received_at: input.received_at,
      items: ["Lamp x1"],
    })
    expect(warns).toEqual([])
  })
  it("skips malformed ids and addresses without sending", async () => {
    const { c, sent } = setup()
    expect(await sendWithdrawalAck(c, { ...input, store_id: "bad id" })).toBe(
      "skipped"
    )
    expect(await sendWithdrawalAck(c, { ...input, order_id: "" })).toBe(
      "skipped"
    )
    expect(await sendWithdrawalAck(c, { ...input, address: "nope" })).toBe(
      "skipped"
    )
    expect(sent).toEqual([])
  })
  it("sends nothing while paused and tells ops", async () => {
    const { c, sent, warns } = setup({ paused: true })
    expect(await sendWithdrawalAck(c, input)).toBe("paused")
    expect(sent).toEqual([])
    expect(warns.join(" ")).toContain("withdrawal.ack_paused")
  })
  it("reports failed when the provider does not confirm", async () => {
    const { c, warns } = setup({ status: "failure" })
    expect(await sendWithdrawalAck(c, input)).toBe("failed")
    expect(warns.join(" ")).toContain("withdrawal.ack_not_confirmed")
  })
  it("reports failed and never throws when the provider throws", async () => {
    const { c, warns } = setup({ createThrows: true })
    expect(await sendWithdrawalAck(c, input)).toBe("failed")
    expect(warns.join(" ")).toContain("withdrawal.ack_failed")
  })
  it("works without a logger", async () => {
    const { c } = setup({ noLogger: true, createThrows: true })
    expect(await sendWithdrawalAck(c, input)).toBe("failed")
  })
})
