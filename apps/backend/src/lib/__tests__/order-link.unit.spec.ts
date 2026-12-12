import { signOrderLink, verifyOrderLink, LINK_TTL_SECONDS } from "../order-link"
import { formatLog } from "../log"

/** B128-02: expiry, rotation, tamper and log redaction of order links. */
const REF = "AbCdEfGhIjKlMnOpQrStUv"
const OTHER = "ZyXwVuTsRqPoNmLkJiHgFe"
const OLD = "o".repeat(40)
const NEW = "n".repeat(40)
const NOW = 1_800_000_000

const env = (cur?: string, prev?: string) =>
  ({
    ORDER_LINK_SECRET: cur,
    ORDER_LINK_SECRET_PREVIOUS: prev,
  }) as NodeJS.ProcessEnv

describe("order link token", () => {
  it("verifies until expiry and not at or after it", () => {
    const t = signOrderLink(REF, NOW, env(NEW))!
    expect(verifyOrderLink(REF, t, NOW, env(NEW))).toBe(true)
    expect(verifyOrderLink(REF, t, NOW + LINK_TTL_SECONDS - 1, env(NEW))).toBe(
      true
    )
    expect(verifyOrderLink(REF, t, NOW + LINK_TTL_SECONDS, env(NEW))).toBe(
      false
    )
  })

  it("rejects another order, an edited expiry, a flipped MAC and junk", () => {
    const t = signOrderLink(REF, NOW, env(NEW))!
    expect(verifyOrderLink(OTHER, t, NOW, env(NEW))).toBe(false)
    const [, exp, m] = t.split(".")
    expect(
      verifyOrderLink(REF, `l1.${Number(exp) + 999}.${m}`, NOW, env(NEW))
    ).toBe(false)
    const flipped = m.slice(0, -1) + (m.endsWith("A") ? "B" : "A")
    expect(verifyOrderLink(REF, `l1.${exp}.${flipped}`, NOW, env(NEW))).toBe(
      false
    )
    for (const bad of [undefined, "", "l1.", `l1.${exp}.short`, t + "x", 42]) {
      expect(verifyOrderLink(REF, bad, NOW, env(NEW))).toBe(false)
    }
  })

  it("refuses a validly signed link whose expiry exceeds the TTL cap", () => {
    const t = signOrderLink(REF, NOW, env(NEW), LINK_TTL_SECONDS + 10)
    expect(verifyOrderLink(REF, t, NOW, env(NEW))).toBe(false)
    const ok = signOrderLink(REF, NOW, env(NEW), LINK_TTL_SECONDS)
    expect(verifyOrderLink(REF, ok, NOW, env(NEW))).toBe(true)
  })

  it("fails closed without a usable secret", () => {
    expect(signOrderLink(REF, NOW, env("short"))).toBeNull()
    const t = signOrderLink(REF, NOW, env(NEW))!
    expect(verifyOrderLink(REF, t, NOW, env(undefined))).toBe(false)
    // a previous secret alone never verifies
    expect(verifyOrderLink(REF, t, NOW, env(undefined, NEW))).toBe(false)
  })

  it("keeps links of the previous secret working during a rotation", () => {
    const issued = signOrderLink(REF, NOW, env(OLD))!
    expect(verifyOrderLink(REF, issued, NOW, env(NEW))).toBe(false)
    expect(verifyOrderLink(REF, issued, NOW, env(NEW, OLD))).toBe(true)
    // still bounded by its own expiry
    expect(
      verifyOrderLink(REF, issued, NOW + LINK_TTL_SECONDS, env(NEW, OLD))
    ).toBe(false)
    // new links are signed with the current secret only
    const fresh = signOrderLink(REF, NOW, env(NEW, OLD))!
    expect(verifyOrderLink(REF, fresh, NOW, env(NEW))).toBe(true)
    expect(verifyOrderLink(REF, fresh, NOW, env(OLD))).toBe(false)
    // a short previous secret is ignored
    expect(verifyOrderLink(REF, issued, NOW, env(NEW, "short"))).toBe(false)
  })

  it("is never written to a log line", () => {
    const t = signOrderLink(REF, NOW, env(NEW))!
    const line = formatLog("test", "x", { token: t, order_ref: REF })
    expect(line).not.toContain(t.split(".")[2])
    expect(line).toContain("token=[redacted]")
    expect(line).toContain(`order_ref=${REF}`)
  })
})
