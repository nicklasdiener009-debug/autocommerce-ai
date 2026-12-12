import fc from "fast-check"
import type {
  AuthorizeRequest,
  Authorization,
  GovernancePort,
} from "../../ops/governance-port"
import { DenyAllGovernance } from "../../ops/governance-port"
import {
  ACK_ACTOR,
  TestAckTransport,
  ackTransportFromEnv,
  failNextTestAcks,
  resetTestAckOutbox,
  sendAcknowledgement,
  testAckOutbox,
  type AckTransport,
} from "../ack"
import {
  DEV_HASH_KEY,
  EmailHashKeyMissing,
  emailHash,
  emailHashKey,
  normaliseEmail,
} from "../email"
import { INTAKE_ACTOR, handleContact, type IntakeDeps } from "../intake"
import { contactBody, honeypotFilled, MAX_MESSAGE_CHARS } from "../schema"
import { checkOrderToken, medusaOrderWithEmail } from "../requester"
import {
  ACK_TEMPLATE_ID,
  escapeHtml,
  localeFor,
  renderAck,
  type AckData,
} from "../templates"

/**
 * AG-010-02 intake: body validation, address hashing, acknowledgement
 * templates, the governance gate in front of every customer message and the
 * intake orchestration, with every service replaced by a fake. All data is
 * synthetic.
 */

const OPTS = { envLabel: "TEST", supportContact: "[support placeholder]" }

const fakeGov = (
  decision: Authorization["decision"] | "throw",
  seen: AuthorizeRequest[] = [],
  confirms: unknown[] = []
): GovernancePort => ({
  async authorize(r) {
    seen.push(r)
    if (decision === "throw") throw new Error("down")
    if (decision === "allow") return { decision, policy_version: "p1" }
    if (decision === "deny")
      return { decision, policy_version: "p1", reasons: ["level_0"] }
    return {
      decision,
      policy_version: "p1",
      reasons: ["level_2"],
      approval_request_id: "apr_1",
    }
  },
  async confirm(ref, outcome) {
    confirms.push([ref, outcome])
  },
  async isPaused() {
    return false
  },
})

describe("contact body (zod)", () => {
  const ok = {
    email: " Guest@Example.TEST ",
    language: "en",
    message: "Where is my parcel?",
  }

  it("accepts a minimal question and normalises the address", () => {
    const r = contactBody.parse(ok)
    expect(r).toMatchObject({
      topic: "question",
      email: "guest@example.test",
      language: "en",
    })
  })

  it("requires privacy_kind exactly for privacy requests", () => {
    expect(
      contactBody.safeParse({ ...ok, topic: "privacy_request" }).success
    ).toBe(false)
    expect(
      contactBody.safeParse({
        ...ok,
        topic: "privacy_request",
        privacy_kind: "deletion",
      }).success
    ).toBe(true)
    expect(
      contactBody.safeParse({ ...ok, privacy_kind: "access" }).success
    ).toBe(false)
  })

  it("needs order_ref and token together", () => {
    expect(contactBody.safeParse({ ...ok, order_ref: "R" }).success).toBe(false)
    expect(contactBody.safeParse({ ...ok, token: "t" }).success).toBe(false)
    expect(
      contactBody.safeParse({ ...ok, order_ref: "R", token: "t" }).success
    ).toBe(true)
  })

  it("refuses unknown fields, bad addresses, languages and oversized text", () => {
    for (const bad of [
      { ...ok, extra: 1 },
      { ...ok, email: "no-at-sign" },
      { ...ok, email: `${"a".repeat(250)}@x.test` },
      { ...ok, language: "fr" },
      { ...ok, market: "NLD" },
      { ...ok, message: "   " },
      { ...ok, message: "x".repeat(MAX_MESSAGE_CHARS + 1) },
      { ...ok, token: "t".repeat(257), order_ref: "R" },
    ])
      expect(contactBody.safeParse(bad).success).toBe(false)
  })

  describe("hostile input (B119-09)", () => {
    const msg = (message: string) =>
      contactBody.parse({ ...ok, message }).message
    const refused = (over: Record<string, unknown>) =>
      contactBody.safeParse({ ...ok, ...over }).success

    it("refuses header injection and an empty or odd sender", () => {
      for (const email of [
        "a@b.test\r\nBcc: victim@x.test",
        "a@b.test\nBcc: victim@x.test",
        "a@b.test%0d%0aBcc:v@x.test",
        "a@b.test, c@d.test",
        "Name <a@b.test>",
        "",
        "   ",
        "a\u0000@b.test",
        "a​@b.test",
        "ä@b.test",
      ])
        expect(refused({ email })).toBe(false)
      expect(refused({ email: undefined })).toBe(false)
      expect(refused({ email: null })).toBe(false)
      expect(refused({ email: ["a@b.test"] })).toBe(false)
    })

    it("strips NUL and control characters, keeps tabs and line breaks", () => {
      expect(msg("Hi\u0000 there\u0007\u001b[31m!")).toBe("Hi there[31m!")
      expect(msg("a\r\nb\rc\nd\te")).toBe("a\nb\nc\nd\te")
      expect(msg("x\u0085y\u009bz")).toBe("xyz")
    })

    it("removes bidi overrides, isolates and BOM; repairs lone surrogates", () => {
      expect(msg("﻿pay ‮DCBA‬ now⁦x⁩")).toBe("pay DCBA nowx")
      expect(msg("a\ud800b\udc00c")).toBe("a�b�c")
      // A valid pair (emoji) and a ZWJ sequence stay intact.
      expect(msg("ok 👍 👩‍💻")).toBe("ok 👍 👩‍💻")
    })

    it("normalises to NFC so one visible text has one stored form", () => {
      expect(msg("Café")).toBe("Café")
    })

    it("keeps HTML as plain text (escaped by every renderer, never parsed)", () => {
      const html = '<p onclick="x()">Hallo<br><script>alert(1)</script></p>'
      expect(msg(html)).toBe(html)
    })

    it("refuses text without visible characters and huge bodies", () => {
      for (const message of [
        "\u0000\u0001",
        "‮‬",
        "​​",
        "\r\n\t",
        "x".repeat(MAX_MESSAGE_CHARS * 2 + 1),
        "x\u0000".repeat(MAX_MESSAGE_CHARS + 1),
        42,
        { text: "hi" },
      ])
        expect(refused({ message })).toBe(false)
      // Controls removed first: 5000 visible characters plus noise pass.
      expect(
        msg("x".repeat(MAX_MESSAGE_CHARS) + "\u0000".repeat(10))
      ).toHaveLength(MAX_MESSAGE_CHARS)
    })

    it("charset: non-Latin text and astral characters pass unchanged", () => {
      for (const t of [
        "Größe 42 passt nicht",
        "Ελληνικά",
        "日本語の質問",
        "𝔘𝔫𝔦",
      ])
        expect(msg(t)).toBe(t)
    })

    it("property: cleaned text has no NUL, controls, bidi controls or lone surrogates", () => {
      fc.assert(
        fc.property(fc.string({ unit: "binary", maxLength: 300 }), (s) => {
          const r = contactBody.safeParse({ ...ok, message: s })
          if (!r.success) return
          const m = r.data.message
          expect(m).not.toMatch(
            /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩﻿]/
          )
          expect(m).not.toMatch(
            /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
          )
          expect(m.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS)
          expect(Buffer.from(m, "utf8").toString("utf8")).toBe(m)
        })
      )
    })
  })

  it("detects a filled honeypot only", () => {
    expect(honeypotFilled({ website: "http://spam" })).toBe(true)
    expect(honeypotFilled({ website: "" })).toBe(false)
    expect(honeypotFilled({ website: null })).toBe(false)
    expect(honeypotFilled({})).toBe(false)
    expect(honeypotFilled(null)).toBe(false)
    expect(honeypotFilled("text")).toBe(false)
  })
})

describe("address hashing", () => {
  it("is keyed, normalised and stable", () => {
    const env = { SUPPORT_EMAIL_HASH_KEY: "k".repeat(32) }
    expect(emailHash(" A@B.TEST ", env)).toBe(emailHash("a@b.test", env))
    expect(emailHash("a@b.test", env)).toMatch(/^[a-f0-9]{64}$/)
    expect(emailHash("a@b.test", env)).not.toBe(
      emailHash("a@b.test", { SUPPORT_EMAIL_HASH_KEY: "j".repeat(32) })
    )
    expect(normaliseEmail("  X@Y.Z ")).toBe("x@y.z")
  })

  it("uses the dev key only in development and test", () => {
    expect(emailHashKey({})).toBe(DEV_HASH_KEY)
    expect(emailHashKey({ AC_ENVIRONMENT: "test" })).toBe(DEV_HASH_KEY)
    expect(emailHashKey({ SUPPORT_EMAIL_HASH_KEY: "short" })).toBe(DEV_HASH_KEY)
    expect(() => emailHashKey({ AC_ENVIRONMENT: "production" })).toThrow(
      EmailHashKeyMissing
    )
    expect(() => emailHashKey({ AC_ENVIRONMENT: "staging" })).toThrow(
      EmailHashKeyMissing
    )
    expect(() => emailHashKey({ NODE_ENV: "production" })).toThrow(
      EmailHashKeyMissing
    )
    expect(
      emailHashKey({
        AC_ENVIRONMENT: "production",
        SUPPORT_EMAIL_HASH_KEY: "p".repeat(16),
      })
    ).toBe("p".repeat(16))
  })
})

describe("acknowledgement templates", () => {
  const data = (over: Partial<AckData> = {}): AckData => ({
    locale: "en",
    kind: "question",
    reference: "scase_01",
    ...over,
  })

  it("renders all three locales with the label and reference", () => {
    for (const locale of ["nl-NL", "de-DE", "en"] as const) {
      const r = renderAck(data({ locale }), OPTS)
      expect(r.subject.startsWith("[TEST] ")).toBe(true)
      expect(r.text).toContain("scase_01")
      expect(r.html).toContain("<code>scase_01</code>")
      const p = renderAck(
        data({ locale, kind: "privacy_request", due_date: "2027-01-10" }),
        OPTS
      )
      expect(p.text).toMatch(/10 januari 2027|10\. Januar 2027|10 January 2027/)
    }
    expect(renderAck(data({ locale: "nl-NL" }), OPTS).subject).toContain(
      "ontvangen"
    )
    expect(renderAck(data({ locale: "de-DE" }), OPTS).subject).toContain(
      "erhalten"
    )
  })

  it("maps languages to locales", () => {
    expect([localeFor("nl"), localeFor("de"), localeFor("en")]).toEqual([
      "nl-NL",
      "de-DE",
      "en",
    ])
  })

  it("escapes HTML and refuses unsafe input", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;"
    )
    const r = renderAck(data(), {
      envLabel: "TEST",
      supportContact: "<b>x</b>",
    })
    expect(r.html).toContain("&lt;b&gt;x&lt;/b&gt;")
    expect(() => renderAck(data({ reference: "<script>" }), OPTS)).toThrow()
    expect(() => renderAck(data(), { ...OPTS, envLabel: "" })).toThrow()
    expect(() => renderAck(data({ kind: "privacy_request" }), OPTS)).toThrow()
    expect(() =>
      renderAck(data({ kind: "privacy_request", due_date: "soon" }), OPTS)
    ).toThrow()
    expect(() => renderAck(data({ locale: "fr" as never }), OPTS)).toThrow()
  })

  it("never promises refunds, discounts or delivery dates", () => {
    for (const locale of ["nl-NL", "de-DE", "en"] as const) {
      const t = renderAck(data({ locale }), OPTS).text.toLowerCase()
      for (const w of [
        "refund",
        "discount",
        "terugbetal",
        "rückerstatt",
        "korting",
        "rabatt",
      ])
        expect(t).not.toContain(w)
    }
  })
})

describe("sendAcknowledgement (governance customer_message.send)", () => {
  const input = {
    store_id: "sc_a",
    market: "nl",
    contact_id: "icon_1",
    to: "guest@example.test",
    data: {
      locale: "en" as const,
      kind: "question" as const,
      reference: "scase_1",
    },
  }
  const transport = () => new TestAckTransport({ NODE_ENV: "test" })
  beforeEach(() => resetTestAckOutbox())

  it("sends nothing and asks nothing without a transport", async () => {
    const seen: AuthorizeRequest[] = []
    expect(
      await sendAcknowledgement(
        { governance: fakeGov("allow", seen), transport: null, options: OPTS },
        input
      )
    ).toEqual({ status: "not_sent", reason: "transport_not_configured" })
    expect(seen).toHaveLength(0)
  })

  it("sends only on allow, as a simulation, with no personal data in the request", async () => {
    const seen: AuthorizeRequest[] = []
    const confirms: unknown[] = []
    const r = await sendAcknowledgement(
      {
        governance: fakeGov("allow", seen, confirms),
        transport: transport(),
        options: OPTS,
      },
      input
    )
    expect(r).toEqual({ status: "sent", reason: "sent" })
    expect(seen[0]).toMatchObject({
      actor: ACK_ACTOR,
      action: "customer_message.send",
      store_id: "sc_a",
      effect_mode: "simulation",
      resource: { type: "intake_contact", id: "icon_1" },
      idempotency_key: "support_ack:icon_1",
      params: { template: ACK_TEMPLATE_ID, locale: "en", kind: "question" },
    })
    expect(Number.isNaN(Date.parse(seen[0].data_observed_at!))).toBe(false)
    expect(JSON.stringify(seen[0])).not.toContain("guest@example.test")
    expect(testAckOutbox).toHaveLength(1)
    expect(testAckOutbox[0]).toMatchObject({
      to: "guest@example.test",
      template: ACK_TEMPLATE_ID,
    })
    expect(confirms).toEqual([
      [{ idempotency_key: "support_ack:icon_1" }, { status: "succeeded" }],
    ])
    // A repeat with the same key is not sent twice by the transport.
    await sendAcknowledgement(
      { governance: fakeGov("allow"), transport: transport(), options: OPTS },
      input
    )
    expect(testAckOutbox).toHaveLength(1)
  })

  it("does not send on deny, require_approval or a governance failure", async () => {
    for (const [d, reason] of [
      ["deny", "governance_denied"],
      ["require_approval", "approval_required"],
      ["throw", "governance_unavailable"],
    ] as const) {
      expect(
        await sendAcknowledgement(
          { governance: fakeGov(d), transport: transport(), options: OPTS },
          input
        )
      ).toEqual({ status: "not_sent", reason })
    }
    expect(
      await sendAcknowledgement(
        {
          governance: DenyAllGovernance,
          transport: transport(),
          options: OPTS,
        },
        input
      )
    ).toEqual({ status: "not_sent", reason: "governance_denied" })
    expect(testAckOutbox).toHaveLength(0)
  })

  it("confirms a failed send and reports it; a live transport is not a simulation", async () => {
    const confirms: unknown[] = []
    failNextTestAcks(1)
    expect(
      await sendAcknowledgement(
        {
          governance: fakeGov("allow", [], confirms),
          transport: transport(),
          options: OPTS,
        },
        input
      )
    ).toEqual({ status: "not_sent", reason: "transport_failed" })
    expect(confirms[0]).toEqual([
      { idempotency_key: "support_ack:icon_1" },
      { status: "failed" },
    ])
    const seen: AuthorizeRequest[] = []
    const live: AckTransport = { kind: "live", send: async () => undefined }
    const gov = fakeGov("allow", seen)
    gov.confirm = async () => {
      throw new Error("confirm down")
    }
    expect(
      await sendAcknowledgement(
        { governance: gov, transport: live, options: OPTS },
        input
      )
    ).toEqual({ status: "sent", reason: "sent" })
    expect(seen[0].effect_mode).toBe("live")
    const failing: AckTransport = {
      kind: "live",
      send: async () => {
        throw new Error("x")
      },
    }
    expect(
      await sendAcknowledgement(
        { governance: gov, transport: failing, options: OPTS },
        input
      )
    ).toEqual({ status: "not_sent", reason: "transport_failed" })
  })

  it("reports a render failure without asking governance", async () => {
    const seen: AuthorizeRequest[] = []
    expect(
      await sendAcknowledgement(
        {
          governance: fakeGov("allow", seen),
          transport: transport(),
          options: OPTS,
        },
        { ...input, data: { ...input.data, reference: "bad ref!" } }
      )
    ).toEqual({ status: "not_sent", reason: "render_failed" })
    expect(seen).toHaveLength(0)
  })

  it("keeps the test transport out of anything but tests", () => {
    expect(() => new TestAckTransport({ NODE_ENV: "production" })).toThrow()
    expect(
      ackTransportFromEnv({ SUPPORT_ACK_TRANSPORT: "test", NODE_ENV: "test" })
    ).toBeInstanceOf(TestAckTransport)
    expect(
      ackTransportFromEnv({
        SUPPORT_ACK_TRANSPORT: "test",
        NODE_ENV: "production",
      })
    ).toBeNull()
    expect(ackTransportFromEnv({ NODE_ENV: "test" })).toBeNull()
  })
})

describe("handleContact", () => {
  type Log = { calls: Array<[string, ...unknown[]]> }
  const make = (
    over: Partial<IntakeDeps> = {},
    gov: GovernancePort = fakeGov("allow")
  ): IntakeDeps & Log => {
    const calls: Log["calls"] = []
    return {
      calls,
      support: {
        async createCase(store, input, actor) {
          calls.push(["createCase", store, input, actor])
          return { id: "scase_1" }
        },
        async recordIdentity(store, id, result, actor) {
          calls.push(["recordIdentity", store, id, result, actor])
          return {}
        },
      },
      privacy: {
        async recordContact(store, input) {
          calls.push(["recordContact", store, input])
          return { id: "icon_1" }
        },
        async createRequest(store, input, actor, now) {
          calls.push(["createRequest", store, input, actor, now])
          return { id: "preq_1", due_at: new Date("2027-01-10T12:00:00Z") }
        },
        async recordVerification(store, id, result, actor) {
          calls.push(["recordVerification", store, id, result, actor])
          return {}
        },
        async setAckOutcome(store, id, outcome) {
          calls.push(["setAckOutcome", store, id, outcome])
          return {}
        },
      },
      identity: {
        async resolveAccess(ref, token) {
          return ref === "REF_GOOD" && token === "tok" ? "cart_1" : null
        },
        async orderForCart() {
          return {
            order_id: "order_1",
            sales_channel_id: "sc_a",
            email: "order-owner@example.test",
          }
        },
      },
      governance: gov,
      transport: new TestAckTransport({ NODE_ENV: "test" }),
      ackOptions: OPTS,
      hashEmail: (e: string) => `hash:${e}`,
      now: () => new Date("2026-12-11T12:00:00Z"),
      ...over,
    }
  }
  const body = (over: Record<string, unknown> = {}) =>
    contactBody.parse({
      email: "guest@example.test",
      language: "de",
      message: "Hallo",
      ...over,
    })
  beforeEach(() => resetTestAckOutbox())

  it("opens a contact_form case, stores the contact and acknowledges", async () => {
    const d = make()
    const r = await handleContact(d, "sc_a", body({ market: "de" }))
    expect(r).toEqual({
      case_id: "scase_1",
      contact_id: "icon_1",
      request_id: null,
      identity: "not_given",
      ack: { status: "sent", reason: "sent" },
    })
    expect(d.calls.map((c) => c[0])).toEqual([
      "createCase",
      "recordContact",
      "setAckOutcome",
    ])
    expect(d.calls[0]).toEqual([
      "createCase",
      "sc_a",
      { market: "de", language: "de", channel: "contact_form", body: "Hallo" },
      INTAKE_ACTOR,
    ])
    expect(d.calls[1][2]).toEqual({
      case_id: "scase_1",
      email: "guest@example.test",
      email_hash: "hash:guest@example.test",
      language: "de",
    })
    expect(testAckOutbox[0].subject).toContain("scase_1")
    expect(testAckOutbox[0].subject).toContain("erhalten")
  })

  it("records a verified identity on the case and the privacy request", async () => {
    const d = make()
    const r = await handleContact(
      d,
      "sc_a",
      body({
        topic: "privacy_request",
        privacy_kind: "access",
        order_ref: "REF_GOOD",
        token: "tok",
      })
    )
    expect(r).toMatchObject({ request_id: "preq_1", identity: "verified" })
    expect(d.calls.map((c) => c[0])).toEqual([
      "createCase",
      "recordContact",
      "recordIdentity",
      "createRequest",
      "recordVerification",
      "setAckOutcome",
    ])
    expect(d.calls[2][3]).toEqual({ verified: true, order_id: "order_1" })
    // The privacy module gets the order address hash to compare (HIGH-1).
    expect(d.calls[4][3]).toEqual({
      verified: true,
      order_id: "order_1",
      // Hash of the order's own address, not of the typed one.
      email_hash: "hash:order-owner@example.test",
    })
    expect(testAckOutbox[0].text).toContain("preq_1")
    expect(testAckOutbox[0].text).toMatch(
      /10 (januari|January) 2027|10\. Januar 2027/
    )
  })

  it("records a failed identity and never leaks why", async () => {
    const d = make()
    const r = await handleContact(
      d,
      "sc_a",
      body({ order_ref: "REF_GOOD", token: "wrong" })
    )
    expect(r.identity).toBe("failed")
    expect(d.calls[2][3]).toEqual({ verified: false })
    const p = make()
    await handleContact(
      p,
      "sc_a",
      body({
        topic: "privacy_request",
        privacy_kind: "deletion",
        order_ref: "X",
        token: "y",
      })
    )
    expect(p.calls.find((c) => c[0] === "recordVerification")![3]).toEqual({
      verified: false,
    })
  })

  it("records a privacy request without verification when no token is given", async () => {
    const d = make({ now: undefined })
    const r = await handleContact(
      d,
      "sc_a",
      body({ topic: "privacy_request", privacy_kind: "correction" })
    )
    expect(r.identity).toBe("not_given")
    expect(d.calls.map((c) => c[0])).not.toContain("recordVerification")
  })

  it("stores the not-sent outcome when governance denies", async () => {
    const d = make({}, DenyAllGovernance)
    const r = await handleContact(d, "sc_a", body())
    expect(r.ack).toEqual({ status: "not_sent", reason: "governance_denied" })
    expect(d.calls[d.calls.length - 1]).toEqual([
      "setAckOutcome",
      "sc_a",
      "icon_1",
      { status: "not_sent", reason: "governance_denied" },
    ])
    expect(testAckOutbox).toHaveLength(0)
  })

  it("property: the message text never reaches governance or the acknowledgement", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .string({ minLength: 8, maxLength: 200 })
          .filter((s) => s.trim().length >= 8),
        async (msg) => {
          resetTestAckOutbox()
          const seen: AuthorizeRequest[] = []
          const d = make({}, fakeGov("allow", seen))
          await handleContact(d, "sc_a", body({ message: msg }))
          const m = msg.trim()
          expect(JSON.stringify(seen)).not.toContain(
            JSON.stringify(m).slice(1, -1)
          )
          expect(testAckOutbox[0].text.includes(m)).toBe(false)
        }
      ),
      { numRuns: 50 }
    )
  })
})

describe("checkOrderToken (HIGH-1)", () => {
  const hash = (e: string) => `hash:${e}`
  const deps = (order: unknown) => ({
    resolveAccess: async (ref: unknown, token: unknown) =>
      ref === "R" && token === "t" ? "cart_1" : null,
    orderForCart: async () => order as any,
  })

  it("returns the order id and the hash of the order's address", async () => {
    expect(
      await checkOrderToken(
        deps({ order_id: "o1", sales_channel_id: "sc_a", email: "A@x.test" }),
        { order_ref: "R", token: "t" },
        "sc_a",
        hash
      )
    ).toEqual({ verified: true, order_id: "o1", email_hash: "hash:A@x.test" })
  })

  it("refuses a wrong token, a missing order and another store; an order without address has no hash", async () => {
    const d = deps({ order_id: "o1", sales_channel_id: "sc_a", email: "  " })
    expect(
      await checkOrderToken(d, { order_ref: "R", token: "x" }, "sc_a", hash)
    ).toEqual({ verified: false })
    expect(
      await checkOrderToken(d, { order_ref: "R", token: "t" }, "sc_b", hash)
    ).toEqual({ verified: false })
    expect(
      await checkOrderToken(
        deps(null),
        { order_ref: "R", token: "t" },
        "sc_a",
        hash
      )
    ).toEqual({ verified: false })
    expect(
      await checkOrderToken(d, { order_ref: "R", token: "t" }, "sc_a", hash)
    ).toEqual({
      verified: true,
      order_id: "o1",
      email_hash: null,
    })
  })

  it("reads id, channel and e-mail through the order_cart link", async () => {
    const graph = jest.fn(async (cfg: any) => {
      if (cfg.entity === "order_cart")
        return {
          data: cfg.filters.cart_id === "cart_1" ? [{ order_id: "o1" }] : [],
        }
      return {
        data:
          cfg.filters.id === "o1"
            ? [{ id: "o1", sales_channel_id: null, email: 5 }]
            : [],
      }
    })
    const read = medusaOrderWithEmail({ graph })
    expect(await read("cart_1")).toEqual({
      order_id: "o1",
      sales_channel_id: null,
      email: null,
    })
    expect(await read("cart_2")).toBeNull()
    const graph2 = jest.fn(async (cfg: any) =>
      cfg.entity === "order_cart"
        ? { data: [{ order_id: "o9" }] }
        : { data: [] }
    )
    expect(await medusaOrderWithEmail({ graph: graph2 })("cart_1")).toBeNull()
    const graph3 = jest.fn(async (cfg: any) =>
      cfg.entity === "order_cart"
        ? { data: [{ order_id: "o1" }] }
        : { data: [{ id: "o1", sales_channel_id: "sc_a", email: "e@x.test" }] }
    )
    expect(await medusaOrderWithEmail({ graph: graph3 })("cart_1")).toEqual({
      order_id: "o1",
      sales_channel_id: "sc_a",
      email: "e@x.test",
    })
    expect(graph.mock.calls[1][0].fields).toContain("email")
  })
})
