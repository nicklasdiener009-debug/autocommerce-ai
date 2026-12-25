import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { ENV_NAMES_FIELD, formatLog, LOGGABLE_ENV_NAMES } from ".."

/**
 * B120-04: no personal data or credential may reach a log line. Fixtures
 * are synthetic; fake keys are built by concatenation.
 */
const value = (line: string, key: string) =>
  new RegExp(`(?:^| )${key}=(\\S+)`).exec(line)?.[1]

describe("formatLog redacts PII and credentials", () => {
  const STRIPE_KEY = "sk_" + "live_" + "abc123DEF456"
  const cases: [string, string, unknown][] = [
    ["email", "x", "jane.doe@example.test"],
    ["email in an id field", "ref", "jane@example.test"],
    ["international phone", "ref", "+49 176 1234567"],
    ["national phone", "ref", "01761234567"],
    ["international phone without plus (B120-04 L2)", "ref", "31612345678"],
    ["address with spaces", "ref", "Hauptstrasse 1, 10115 Berlin"],
    [
      "signed order-link token",
      "ref",
      "l1.1765500000.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCd",
    ],
    ["Stripe client secret", "ref", "pi_3Abc123_secret_XyZ789"],
    ["Stripe setup secret", "ref", "seti_1Abc_secret_Def"],
    ["Stripe API key", "ref", STRIPE_KEY],
    ["Stripe webhook secret", "ref", "whsec_" + "abc123"],
    ["JWT", "ref", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig"],
    ["bearer value", "ref", "Bearer_abc123"],
    ["payload object", "ref", { email: "a@b.test" }],
  ]
  it.each(cases)("%s", (_n, key, v) => {
    expect(value(formatLog("t", "e", { [key]: v }), key)).toBe("[redacted]")
  })

  it.each([
    "email",
    "customer_email",
    "phone",
    "first_name",
    "last_name",
    "full_name",
    "customer_name",
    "address",
    "shipping_address",
    "postal_code",
    "city",
    "token",
    "order_token",
    "link_token",
    "client_secret",
    "password",
    "authorization",
    "cookie",
    "api_key",
    "ip",
    "client_ip",
    "recipient",
  ])("a field named %s is redacted whatever its value", (key) => {
    expect(value(formatLog("t", "e", { [key]: "Jane" }), key)).toBe(
      "[redacted]"
    )
  })

  it("shows env-variable names under variables but still redacts secrets there (B159-06)", () => {
    expect(formatLog("g", "e", { variables: "STRIPE_LIVE_SECRET_KEY" })).toBe(
      "[g] e variables=STRIPE_LIVE_SECRET_KEY"
    )
    expect(
      formatLog("g", "e", {
        variables: "STRIPE_LIVE_SECRET_KEY:STRIPE_LIVE_WEBHOOK_SECRET",
      })
    ).toContain("STRIPE_LIVE_WEBHOOK_SECRET")
    for (const v of [
      "sk_live_" + "abc123",
      "pi_1Abc_secret_" + "xyz",
      "whsec_" + "abc",
      "STRIPE_LIVE_SECRET_KEY:sk_live_" + "abc",
    ]) {
      expect(formatLog("g", "e", { variables: v })).toBe(
        "[g] e variables=[redacted]"
      )
    }
    expect(formatLog("g", "e", { other: "STRIPE_LIVE_SECRET_KEY" })).toBe(
      "[g] e other=[redacted]"
    )
  })

  it("keeps identifiers, codes and counts", () => {
    const line = formatLog("t", "e", {
      order_id: "order_01JABCDEF",
      payment_session_id: "payses_01ABC",
      checkout_session_id: "cs_test_a1B2c3",
      payment_intent: "pi_3Abc123",
      subject_key: "msub_" + "a".repeat(64),
      code: "invalid_state",
      count: 1234567,
      limiter: "supplier_orders_admin_ip",
      fail_mode: "closed",
      store_id: "sc_store_a",
    })
    expect(line).not.toContain("[redacted]")
    expect(value(line, "count")).toBe("1234567")
  })
})

/**
 * Static guard over the log callers: every logger/console call in src/
 * outside operator scripts either goes through formatLog or passes no
 * personal-data identifier, an error message or a whole payload.
 */
describe("log callers", () => {
  const SRC = join(__dirname, "..", "..", "..")
  const files: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) {
        if (n === "__tests__" || n === "node_modules" || n === "admin") continue
        walk(p)
      } else if (/\.tsx?$/.test(n) && !/\.spec\.tsx?$/.test(n)) files.push(p)
    }
  }
  walk(SRC)
  const CALL = /\b(?:logger|console|log)\??\.(?:info|warn|error|debug|log)\(/g
  const PII =
    /email|phone|address|first_name|last_name|password|secret|token|\.message\b|JSON\.stringify\((?:req|body|input|data|payload|customer|order)\b/i

  function calls(src: string): string[] {
    const out: string[] = []
    for (const m of src.matchAll(CALL)) {
      let i = (m.index ?? 0) + m[0].length
      let depth = 1
      while (depth && i < src.length) {
        const c = src[i++]
        if (c === "(") depth++
        else if (c === ")") depth--
      }
      out.push(src.slice(m.index, i))
    }
    return out
  }

  it("found the source tree", () => {
    expect(files.length).toBeGreaterThan(100)
  })

  it("no formatLog call passes a token or secret generator result (B120-04 L1)", () => {
    const TOKENISH =
      /\b(?:rotateToken|issue[A-Z]\w*|accessToken|access_token|signOrderLink|randomBytes|createHmac)\b/
    const bad: string[] = []
    for (const f of files) {
      const rel = relative(SRC, f)
      if (rel.startsWith("scripts")) continue
      const src = readFileSync(f, "utf8")
      for (const m of src.matchAll(/\bformatLog\(/g)) {
        let i = (m.index ?? 0) + m[0].length
        let depth = 1
        while (depth && i < src.length) {
          const c = src[i++]
          if (c === "(") depth++
          else if (c === ")") depth--
        }
        const call = src.slice(m.index, i)
        if (TOKENISH.test(call)) bad.push(`${rel}: ${call.slice(0, 120)}`)
      }
    }
    expect(bad).toEqual([])
  })

  it("no raw log call carries personal data, secrets or error messages", () => {
    const bad: string[] = []
    for (const f of files) {
      const rel = relative(SRC, f)
      if (rel.startsWith("scripts")) continue
      for (const call of calls(readFileSync(f, "utf8"))) {
        if (call.includes("formatLog(")) continue
        if (PII.test(call)) bad.push(`${rel}: ${call.slice(0, 120)}`)
      }
    }
    expect(bad).toEqual([])
  })
})

describe("B180-04: env var name field (allow-list only)", () => {
  const SK_LIVE = "sk_" + "live_" + "unit_FAKE_VALUE"
  it("prints allow-listed variable names", () => {
    const line = formatLog("t", "e", {
      [ENV_NAMES_FIELD]: "STRIPE_LIVE_SECRET_KEY:STRIPE_SECRET_KEY",
    })
    expect(value(line, ENV_NAMES_FIELD)).toBe(
      "STRIPE_LIVE_SECRET_KEY:STRIPE_SECRET_KEY"
    )
  })
  it.each([
    ["live key value", SK_LIVE],
    ["webhook secret", "whsec_" + "unit_live"],
    ["client secret", "pi_3Abc_secret_XyZ"],
    ["email", "jane@example.test"],
    ["credential-named variable", "MY_PRIVATE_TOKEN"],
    ["lower-case value", "abc123def"],
    ["name with value", "STRIPE_LIVE_SECRET_KEY=" + SK_LIVE],
  ])("redacts a %s placed in the field", (_label, secret) => {
    for (const v of [secret, "STRIPE_LIVE_SECRET_KEY:" + secret]) {
      const line = formatLog("t", "e", { [ENV_NAMES_FIELD]: v })
      expect(line).not.toContain(secret)
      expect(line).toContain("[redacted]")
    }
  })
  it("prints other plain variable names, as before", () => {
    const line = formatLog("t", "e", { [ENV_NAMES_FIELD]: "SOME_CONFIG" })
    expect(value(line, ENV_NAMES_FIELD)).toBe("SOME_CONFIG")
  })
  it("every entry is an exact allow-listed name", () => {
    for (const n of LOGGABLE_ENV_NAMES) {
      expect(n).toMatch(/^[A-Z][A-Z0-9_]*$/)
    }
  })
})
