import { Modules } from "@medusajs/framework/utils"
import {
  DbAlertStateStore,
  INTENTS_KEY,
  STATE_KEY,
  containerMailer,
  type AlertDb,
} from "../medusa"

/**
 * A fake of Medusa 2.23 createNotifications: a new key is created and its
 * record returned; an existing `failure` key is resent in place and NOTHING is
 * returned; an existing `success` or `pending` key is skipped, nothing
 * returned (notification-module-service.js createNotifications_).
 */
function medusaLike(sendOk: () => boolean) {
  const records = new Map<string, string>()
  const sends: string[] = []
  const notifications = {
    async createNotifications(d: { idempotency_key: string }) {
      const prev = records.get(d.idempotency_key)
      if (prev && prev !== "failure") return undefined
      sends.push(d.idempotency_key)
      const status = sendOk() ? "success" : "failure"
      records.set(d.idempotency_key, status)
      return prev ? undefined : { status }
    },
    async listNotifications(f: { idempotency_key: string }) {
      const s = records.get(f.idempotency_key)
      return s ? [{ status: s }] : []
    },
  }
  const c = {
    resolve: (k: string) => (k === Modules.NOTIFICATION ? notifications : null),
  } as never
  return { c, records, sends }
}

const mail = (key: string) => ({
  to: "owner@example.test",
  template: "ops-alert",
  data: {},
  idempotency_key: key,
})

describe("containerMailer (IR-W2-154 M1)", () => {
  it("a resend of a failed key that goes through counts as sent", async () => {
    let ok = false
    const m = medusaLike(() => ok)
    const send = containerMailer(m.c)
    await expect(send(mail("k1"))).rejects.toThrow("ac-mail:not_confirmed")
    ok = true
    await expect(send(mail("k1"))).resolves.toBeUndefined()
    expect(m.sends).toEqual(["k1", "k1"])
  })
  it("an already sent key is confirmed without a second send", async () => {
    const m = medusaLike(() => true)
    const send = containerMailer(m.c)
    await send(mail("k2"))
    await expect(send(mail("k2"))).resolves.toBeUndefined()
    expect(m.sends).toEqual(["k2"])
  })
  it("a pending (unknown) or failed resend still throws", async () => {
    const m = medusaLike(() => false)
    m.records.set("k3", "pending")
    const send = containerMailer(m.c)
    await expect(send(mail("k3"))).rejects.toThrow("not_confirmed")
    await expect(send(mail("k4"))).rejects.toThrow("not_confirmed")
    await expect(send(mail("k4"))).rejects.toThrow("not_confirmed")
  })
})

function memDb(): AlertDb & { kv: Map<string, unknown> } {
  const kv = new Map<string, unknown>()
  return {
    kv,
    get: async <T>(k: string) => (kv.has(k) ? (kv.get(k) as T) : null),
    set: async (k, v) => void kv.set(k, JSON.parse(JSON.stringify(v))),
    addJobFailure: async () => {},
    jobFailureCounts: async () => ({}),
  }
}

describe("DbAlertStateStore intents (B140-05b G6)", () => {
  it("writes intents outside the pass and clears them with the state", async () => {
    const outer = memDb()
    const trx = memDb()
    const store = new DbAlertStateStore(trx, outer)
    await store.intents!.save(
      "backend_down:ready:firing",
      "2026-12-13T00:00:00.000Z"
    )
    await store.intents!.save("x:y:firing", "2026-12-13T00:01:00.000Z")
    expect(await store.intents!.load()).toEqual({
      "backend_down:ready:firing": "2026-12-13T00:00:00.000Z",
      "x:y:firing": "2026-12-13T00:01:00.000Z",
    })
    expect(trx.kv.has(INTENTS_KEY)).toBe(false)
    await store.save({})
    expect(trx.kv.get(INTENTS_KEY)).toEqual({})
    expect(trx.kv.get(STATE_KEY)).toEqual({})
  })
  it("has no intents without an outer connection", () => {
    expect(new DbAlertStateStore(memDb()).intents).toBeUndefined()
  })
})
