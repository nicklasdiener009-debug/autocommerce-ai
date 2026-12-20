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

/** B134-05 (b): clock skew between issuer and verifier (frozen time, injected seconds). */
describe("order link token under clock skew", () => {
  const t = () => signOrderLink(REF, NOW, env(NEW))!

  it("a verifier clock ahead by up to the TTL minus one second still accepts, then rejects at expiry", () => {
    expect(verifyOrderLink(REF, t(), NOW + 3_600, env(NEW))).toBe(true)
    expect(
      verifyOrderLink(REF, t(), NOW + LINK_TTL_SECONDS - 1, env(NEW))
    ).toBe(true)
    expect(verifyOrderLink(REF, t(), NOW + LINK_TTL_SECONDS, env(NEW))).toBe(
      false
    )
  })

  it("a verifier clock behind the issuer (even a day) accepts: expiry is absolute, not issue-relative", () => {
    expect(verifyOrderLink(REF, t(), NOW - 86_400, env(NEW))).toBe(true)
  })

  it("a link issued by a clock one day ahead lives one day longer on a correct clock, never forever", () => {
    const ahead = signOrderLink(REF, NOW + 86_400, env(NEW))!
    expect(verifyOrderLink(REF, ahead, NOW + LINK_TTL_SECONDS, env(NEW))).toBe(
      true
    )
    expect(
      verifyOrderLink(REF, ahead, NOW + 86_400 + LINK_TTL_SECONDS, env(NEW))
    ).toBe(false)
  })

  it("fractional seconds floor on issue and compare exactly on verify", () => {
    const tok = signOrderLink(REF, NOW + 0.9, env(NEW))!
    const exp = NOW + LINK_TTL_SECONDS
    expect(verifyOrderLink(REF, tok, exp - 0.001, env(NEW))).toBe(true)
    expect(verifyOrderLink(REF, tok, exp, env(NEW))).toBe(false)
  })

  it("a non-finite or NaN clock never verifies a link", () => {
    expect(verifyOrderLink(REF, t(), NaN, env(NEW))).toBe(false)
    expect(verifyOrderLink(REF, t(), Infinity, env(NEW))).toBe(false)
  })

  it("a link survives a secret rotation until its own expiry", () => {
    const old = signOrderLink(REF, NOW, env(OLD))!
    expect(
      verifyOrderLink(REF, old, NOW + LINK_TTL_SECONDS - 1, env(NEW, OLD))
    ).toBe(true)
    expect(
      verifyOrderLink(REF, old, NOW + LINK_TTL_SECONDS, env(NEW, OLD))
    ).toBe(false)
  })
})
