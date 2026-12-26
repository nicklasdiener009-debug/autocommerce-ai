import {
  assertLivePaymentsForStore,
  assertNoLiveStripeKeys,
  assertStripeKeyAllowed,
  assertStripeKeysForBoot,
  assertStripeTestKey,
  activeStripeKey,
  containsLiveStripeKey,
  LIVE_PAYMENT_PATHS_READY,
  LiveStripeConfigError,
  LivePaymentsStoreError,
  livePaymentsDecision,
  livePolicyDecision,
  isLiveStripeKey,
  stripeWebhookSecret,
  stripeWebhookSecretPrevious,
} from "../guard"
import { formatLog } from "../log"

// Fake keys only, built by concatenation so no secret scanner sees a literal.
const L = "_" + "live_"
const SK_LIVE = "sk" + L + "unit_FAKE_VALUE"
const RK_LIVE = "rk" + L + "unit_FAKE_VALUE"
const PK_LIVE = "pk" + L + "unit_FAKE_VALUE"
const SK_TEST = "sk_test_unit"
const WH_TEST = "whsec_" + "unit_test"
const WH_LIVE = "whsec_" + "unit_live"

/** Every condition of the live-payments policy satisfied. */
const POLICY = {
  AC_ALLOW_LIVE_PAYMENTS: "true",
  AC_LIVE_PAYMENT_STORES: "acstore_01ABC,acstore_02DEF",
  NODE_ENV: "production",
  AC_ENVIRONMENT: "production",
}

const quiet = () => ({ error: jest.fn(), warn: jest.fn() })

describe("live-key guard: test mode (default)", () => {
  it("accepts absent and test keys", () => {
    for (const k of [undefined, "", SK_TEST, "rk_test_abc"]) {
      expect(() => assertStripeTestKey(k)).not.toThrow()
      expect(() => assertStripeKeyAllowed(k, "X", {})).not.toThrow()
    }
  })

  it.each([SK_LIVE, RK_LIVE, PK_LIVE, "pk_test_abc", "whatever"])(
    "strict check refuses %s",
    (key) => {
      expect(() => assertStripeTestKey(key)).toThrow(/TEST mode only/)
    }
  )

  it("never echoes the key value", () => {
    for (const run of [
      () => assertStripeTestKey(SK_LIVE),
      () => assertStripeKeyAllowed(SK_LIVE, "STRIPE_TEST_SECRET_KEY", {}),
      () =>
        assertStripeKeysForBoot({ STRIPE_TEST_SECRET_KEY: SK_LIVE }, quiet()),
    ]) {
      expect(run).toThrow(/STRIPE_TEST_SECRET_KEY/)
      try {
        run()
      } catch (e) {
        expect(String(e)).not.toContain("FAKE_VALUE")
      }
    }
  })

  it("strict scan finds a live key (incl. publishable) in any variable", () => {
    expect(() => assertNoLiveStripeKeys({ SOMETHING_ELSE: SK_LIVE })).toThrow(
      /SOMETHING_ELSE/
    )
    expect(() => assertNoLiveStripeKeys({ NEXT_PUBLIC_X: PK_LIVE })).toThrow(
      /NEXT_PUBLIC_X/
    )
    expect(() =>
      assertNoLiveStripeKeys({ STRIPE_SECRET_KEY: SK_LIVE })
    ).toThrow()
    // Strict even when the live policy holds (analytics stays test-only).
    expect(() =>
      assertNoLiveStripeKeys({ ...POLICY, STRIPE_TEST_SECRET_KEY: SK_LIVE })
    ).toThrow()
    expect(() =>
      assertNoLiveStripeKeys({ STRIPE_TEST_SECRET_KEY: SK_TEST })
    ).not.toThrow()
  })

  it("boot without live keys is test mode and logs nothing", () => {
    const log = quiet()
    expect(
      assertStripeKeysForBoot({ STRIPE_TEST_SECRET_KEY: SK_TEST }, log)
    ).toBe("test")
    expect(assertStripeKeysForBoot({}, log)).toBe("test")
    expect(log.warn).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
    // A publishable key in a secret variable is refused.
    expect(() =>
      assertStripeKeysForBoot({ STRIPE_SECRET_KEY: "pk_test_x" }, log)
    ).toThrow(/STRIPE_SECRET_KEY/)
  })
})

describe("live-key guard: policy matrix (B115-02)", () => {
  it("B119-10: payment paths are TEST-only, so the code gate is closed", () => {
    expect(LIVE_PAYMENT_PATHS_READY).toBe(false)
    const d = livePaymentsDecision(POLICY)
    expect(d.allowed).toBe(false)
    if (!d.allowed) expect(d.reasons).toEqual(["live_paths_not_ready"])
    for (const key of [SK_LIVE, RK_LIVE]) {
      expect(() =>
        assertStripeKeyAllowed(key, "STRIPE_TEST_SECRET_KEY", POLICY)
      ).toThrow(/live_paths_not_ready/)
    }
  })

  it("the full operator policy lists the stores (gate open only in tests)", () => {
    const p = livePolicyDecision(POLICY)
    expect(p.allowed).toBe(true)
    const d = livePaymentsDecision(POLICY, true)
    expect(d.allowed).toBe(true)
    if (d.allowed) {
      expect([...d.stores]).toEqual(["acstore_01ABC", "acstore_02DEF"])
    }
  })

  // Each row breaks exactly one condition; every row must refuse.
  const ROWS: [string, Record<string, string | undefined>, string][] = [
    ["flag missing", { AC_ALLOW_LIVE_PAYMENTS: undefined }, "flag_not_true"],
    ["flag 1", { AC_ALLOW_LIVE_PAYMENTS: "1" }, "flag_not_true"],
    ["flag TRUE", { AC_ALLOW_LIVE_PAYMENTS: "TRUE" }, "flag_not_true"],
    ["flag yes", { AC_ALLOW_LIVE_PAYMENTS: "yes" }, "flag_not_true"],
    ["flag padded", { AC_ALLOW_LIVE_PAYMENTS: " true" }, "flag_not_true"],
    [
      "stores missing",
      { AC_LIVE_PAYMENT_STORES: undefined },
      "store_flag_missing",
    ],
    ["stores blank", { AC_LIVE_PAYMENT_STORES: "  " }, "store_flag_missing"],
    ["stores wildcard", { AC_LIVE_PAYMENT_STORES: "*" }, "store_flag_invalid"],
    ["stores all", { AC_LIVE_PAYMENT_STORES: "all" }, "store_flag_invalid"],
    [
      "stores empty entry",
      { AC_LIVE_PAYMENT_STORES: "acstore_1," },
      "store_flag_invalid",
    ],
    [
      "stores bad id",
      { AC_LIVE_PAYMENT_STORES: "acstore_1,sc_2" },
      "store_flag_invalid",
    ],
    ["NODE_ENV test", { NODE_ENV: "test" }, "node_env_not_production"],
    ["NODE_ENV staging", { NODE_ENV: "staging" }, "node_env_not_production"],
    [
      "NODE_ENV development",
      { NODE_ENV: "development" },
      "node_env_not_production",
    ],
    ["NODE_ENV missing", { NODE_ENV: undefined }, "node_env_not_production"],
    [
      "AC_ENVIRONMENT staging",
      { AC_ENVIRONMENT: "staging" },
      "ac_environment_not_production",
    ],
    [
      "AC_ENVIRONMENT test",
      { AC_ENVIRONMENT: "test" },
      "ac_environment_not_production",
    ],
    [
      "AC_ENVIRONMENT missing",
      { AC_ENVIRONMENT: undefined },
      "ac_environment_not_production",
    ],
  ]

  it.each(ROWS)("%s: refused (%s)", (_name, over, reason) => {
    const env = { ...POLICY, ...over }
    const d = livePolicyDecision(env)
    expect(d.allowed).toBe(false)
    if (!d.allowed) expect(d.reasons).toEqual([reason])
    const g = livePaymentsDecision(env, true)
    if (!g.allowed) expect(g.reasons).toEqual([reason])
    expect(g.allowed).toBe(false)
    for (const key of [SK_LIVE, RK_LIVE]) {
      expect(() =>
        assertStripeKeyAllowed(key, "STRIPE_TEST_SECRET_KEY", env)
      ).toThrow(new RegExp(reason))
    }
    const log = quiet()
    expect(() =>
      assertStripeKeysForBoot({ ...env, STRIPE_TEST_SECRET_KEY: SK_LIVE }, log)
    ).toThrow(/refusing to start/)
    const line = log.error.mock.calls.flat().join("\n")
    expect(line).toContain("boot.live_key_refused")
    expect(line).toContain(reason)
    expect(line).not.toContain("FAKE_VALUE")
  })

  it("nothing set at all: every reason is listed", () => {
    const d = livePaymentsDecision({})
    expect(d.allowed).toBe(false)
    if (!d.allowed) expect(d.reasons).toHaveLength(5)
  })

  it.each([
    ["secret", { STRIPE_TEST_SECRET_KEY: SK_LIVE }],
    ["restricted", { STRIPE_API_KEY: RK_LIVE }],
    ["publishable elsewhere", { STRIPE_PUBLISHABLE_KEY: PK_LIVE }],
  ])(
    "B119-10: a %s live key with the full policy still refuses to boot (paths TEST-only)",
    (_n, keys) => {
      const log = quiet()
      expect(() =>
        assertStripeKeysForBoot({ ...POLICY, ...keys }, log)
      ).toThrow(/live_paths_not_ready/)
      const line = log.error.mock.calls.flat().join("\n")
      expect(line).toContain("boot.live_key_refused")
      expect(line).toContain("live_paths_not_ready")
      expect(line).not.toContain("FAKE_VALUE")
      expect(log.warn).not.toHaveBeenCalled()
    }
  )

  it("a publishable key in a secret variable stays refused under the policy", () => {
    expect(() =>
      assertStripeKeysForBoot(
        { ...POLICY, STRIPE_SECRET_KEY: PK_LIVE },
        quiet()
      )
    ).toThrow(/STRIPE_SECRET_KEY/)
  })

  it("checkout start: only listed stores take live payments", () => {
    // B119-10: closed gate refuses even a listed store.
    expect(() =>
      assertLivePaymentsForStore("acstore_01ABC", SK_LIVE, POLICY)
    ).toThrow(LivePaymentsStoreError)
    // Store-list logic with the gate opened (tests only).
    expect(() =>
      assertLivePaymentsForStore("acstore_01ABC", SK_LIVE, POLICY, true)
    ).not.toThrow()
    expect(() =>
      assertLivePaymentsForStore("acstore_99", SK_LIVE, POLICY, true)
    ).toThrow(LivePaymentsStoreError)
    expect(() =>
      assertLivePaymentsForStore(null, SK_LIVE, POLICY, true)
    ).toThrow(LivePaymentsStoreError)
    expect(() =>
      assertLivePaymentsForStore(
        "acstore_01ABC",
        SK_LIVE,
        { ...POLICY, AC_ENVIRONMENT: "staging" },
        true
      )
    ).toThrow(LivePaymentsStoreError)
    // Test keys are never affected.
    expect(() => assertLivePaymentsForStore(null, SK_TEST, {})).not.toThrow()
    expect(() => assertLivePaymentsForStore(null, undefined, {})).not.toThrow()
  })

  it("medusa-config.ts refuses to load with a live key in the test env", () => {
    const before = process.env.STRIPE_TEST_SECRET_KEY
    process.env.STRIPE_TEST_SECRET_KEY = SK_LIVE
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined)
    try {
      jest.isolateModules(() => {
        expect(() => require("../../../../medusa-config")).toThrow(
          /TEST mode only/
        )
      })
      expect(spy.mock.calls.flat().join("\n")).toContain(
        "node_env_not_production"
      )
    } finally {
      spy.mockRestore()
      if (before === undefined) {
        delete process.env.STRIPE_TEST_SECRET_KEY
      } else {
        process.env.STRIPE_TEST_SECRET_KEY = before
      }
    }
  })
})

describe("formatLog", () => {
  it("keeps identifiers and redacts anything else", () => {
    const line = formatLog("x", "evt", {
      event_id: "evt_1",
      email: "a@example.com",
      key: "sk_test_abc",
      secret: "whsec_abc",
      addr: "Teststraat 1",
      missing: undefined,
    })
    expect(line).toBe(
      "[x] evt event_id=evt_1 email=[redacted] key=[redacted] secret=[redacted] addr=[redacted]"
    )
  })
})

describe("live-key guard: open code gate (B121-06, test-only seam)", () => {
  it("the code gate is closed in this build", () => {
    expect(LIVE_PAYMENT_PATHS_READY).toBe(false)
  })
  it("assertStripeKeyAllowed accepts a live secret only with the full policy and an open gate", () => {
    expect(() =>
      assertStripeKeyAllowed(SK_LIVE, "STRIPE_SECRET_KEY", POLICY, true)
    ).not.toThrow()
    expect(() =>
      assertStripeKeyAllowed(SK_LIVE, "STRIPE_SECRET_KEY", POLICY)
    ).toThrow(/live_paths_not_ready/)
    expect(() =>
      assertStripeKeyAllowed(SK_LIVE, "STRIPE_SECRET_KEY", {}, true)
    ).toThrow(/refusing to start/)
    expect(() =>
      assertStripeKeyAllowed(PK_LIVE, "STRIPE_SECRET_KEY", POLICY, true)
    ).toThrow(/refusing to start/)
  })
  it("boot starts in live mode with one loud warning when policy and gate allow it", () => {
    const log = quiet()
    expect(
      assertStripeKeysForBoot(
        {
          ...POLICY,
          STRIPE_LIVE_SECRET_KEY: SK_LIVE,
          STRIPE_TEST_SECRET_KEY: SK_TEST,
          STRIPE_WEBHOOK_SECRET: WH_TEST,
          STRIPE_LIVE_WEBHOOK_SECRET: WH_LIVE,
        },
        log,
        true
      )
    ).toBe("live")
    expect(log.error).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledTimes(1)
    const line = log.warn.mock.calls[0][0] as string
    expect(line).toContain("boot.LIVE_PAYMENTS_ENABLED")
    expect(line).toContain("STRIPE_LIVE_SECRET_KEY")
    expect(line).not.toContain(SK_LIVE)
  })
  it("boot with an open gate still refuses a live publishable key in a secret variable", () => {
    expect(() =>
      assertStripeKeysForBoot(
        { ...POLICY, STRIPE_SECRET_KEY: PK_LIVE },
        quiet(),
        true
      )
    ).toThrow(/refusing to start/)
  })
  it("the same live boot env is refused while the gate is closed", () => {
    const log = quiet()
    expect(() =>
      assertStripeKeysForBoot({ ...POLICY, STRIPE_SECRET_KEY: RK_LIVE }, log)
    ).toThrow(/live_paths_not_ready/)
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(log.warn).not.toHaveBeenCalled()
  })
})

describe("default environment (process.env, no live keys in tests)", () => {
  it("every guard reads process.env when no env is passed", () => {
    expect(Object.values(process.env).some((v) => /_live_/.test(v ?? ""))).toBe(
      false
    )
    expect(livePolicyDecision().allowed).toBe(false)
    expect(livePaymentsDecision().allowed).toBe(false)
    expect(() => assertNoLiveStripeKeys()).not.toThrow()
    expect(assertStripeKeysForBoot(undefined, quiet())).toBe("test")
    expect(() =>
      assertLivePaymentsForStore("acstore_01ABC", SK_TEST)
    ).not.toThrow()
    expect(() => assertLivePaymentsForStore("acstore_01ABC", SK_LIVE)).toThrow(
      LivePaymentsStoreError
    )
  })
})

describe("B132-08: IR-W2-101 lows (key naming, boot mode, webhook secret)", () => {
  const OPEN = { ...POLICY, STRIPE_WEBHOOK_SECRET: WH_TEST }

  it("L8: a live key under STRIPE_TEST_SECRET_KEY never boots, even with policy and open gate", () => {
    const log = quiet()
    expect(() =>
      assertStripeKeysForBoot(
        {
          ...OPEN,
          STRIPE_TEST_SECRET_KEY: SK_LIVE,
          STRIPE_LIVE_WEBHOOK_SECRET: WH_LIVE,
        },
        log,
        true
      )
    ).toThrow(/live_key_in_test_variable/)
    const line = log.error.mock.calls.flat().join("\n")
    expect(line).toContain("boot.live_key_refused")
    expect(line).not.toContain("FAKE_VALUE")
    expect(log.warn).not.toHaveBeenCalled()
    // Request-time path too (stripeOptionsFromEnv reads activeStripeKey).
    expect(() =>
      activeStripeKey({ ...OPEN, STRIPE_TEST_SECRET_KEY: SK_LIVE }, true)
    ).toThrow(/STRIPE_TEST_SECRET_KEY/)
  })

  it("L8: STRIPE_LIVE_SECRET_KEY must hold a live secret and is used only under the policy", () => {
    expect(() => activeStripeKey({ STRIPE_LIVE_SECRET_KEY: SK_TEST })).toThrow(
      LiveStripeConfigError
    )
    expect(() =>
      activeStripeKey({ ...OPEN, STRIPE_LIVE_SECRET_KEY: PK_LIVE }, true)
    ).toThrow(/not_a_live_secret/)
    const log = quiet()
    expect(() =>
      assertStripeKeysForBoot({ STRIPE_LIVE_SECRET_KEY: SK_TEST }, log)
    ).toThrow(/not_a_live_secret/)
    // IR-W2-133 L1: the refusal is logged (name + reason, never the value).
    expect(log.error).toHaveBeenCalledTimes(1)
    const line = String(log.error.mock.calls[0][0])
    expect(line).toContain("boot.live_config_refused")
    expect(line).toContain("STRIPE_LIVE_SECRET_KEY")
    expect(line).toContain("not_a_live_secret")
    expect(line).not.toContain(SK_TEST)
    // Gate closed (this build): refused whatever the policy says.
    expect(() =>
      activeStripeKey({ ...OPEN, STRIPE_LIVE_SECRET_KEY: SK_LIVE })
    ).toThrow(/live_paths_not_ready/)
    expect(
      activeStripeKey(
        {
          ...OPEN,
          STRIPE_LIVE_SECRET_KEY: SK_LIVE,
          STRIPE_TEST_SECRET_KEY: SK_TEST,
        },
        true
      )
    ).toEqual({ name: "STRIPE_LIVE_SECRET_KEY", key: SK_LIVE })
    expect(activeStripeKey({ STRIPE_TEST_SECRET_KEY: SK_TEST })).toEqual({
      name: "STRIPE_TEST_SECRET_KEY",
      key: SK_TEST,
    })
  })

  it("L6: policy set but the provider key is test: boot is test, unused live keys get their own warning", () => {
    for (const extra of [
      { STRIPE_SECRET_KEY: SK_LIVE },
      { STRIPE_PUBLISHABLE_KEY: PK_LIVE },
    ]) {
      const log = quiet()
      expect(
        assertStripeKeysForBoot(
          { ...OPEN, STRIPE_TEST_SECRET_KEY: SK_TEST, ...extra },
          log,
          true
        )
      ).toBe("test")
      const lines = log.warn.mock.calls.flat().join("\n")
      expect(lines).toContain("boot.live_keys_unused")
      expect(lines).not.toContain("LIVE_PAYMENTS_ENABLED")
      expect(lines).not.toContain("FAKE_VALUE")
    }
  })

  it("L7: live boot needs its own webhook secret, distinct from the test one", () => {
    const base = { ...OPEN, STRIPE_LIVE_SECRET_KEY: SK_LIVE }
    expect(() => assertStripeKeysForBoot(base, quiet(), true)).toThrow(
      /live_webhook_secret_missing/
    )
    expect(() =>
      assertStripeKeysForBoot(
        { ...base, STRIPE_LIVE_WEBHOOK_SECRET: "not-a-secret" },
        quiet(),
        true
      )
    ).toThrow(/live_webhook_secret_missing/)
    expect(() =>
      assertStripeKeysForBoot(
        { ...base, STRIPE_LIVE_WEBHOOK_SECRET: WH_TEST },
        quiet(),
        true
      )
    ).toThrow(/live_webhook_secret_same_as_test/)
  })

  it("L7: a live webhook secret with no test secret set boots (B159-06)", () => {
    const { STRIPE_WEBHOOK_SECRET: _unused, ...noTest } = OPEN
    void _unused
    expect(() =>
      assertStripeKeysForBoot(
        {
          ...noTest,
          STRIPE_LIVE_SECRET_KEY: SK_LIVE,
          STRIPE_LIVE_WEBHOOK_SECRET: WH_LIVE,
        },
        quiet(),
        true
      )
    ).not.toThrow()
  })

  it("B138-02: the rotation secret is test mode only, and optional", () => {
    expect(
      stripeWebhookSecretPrevious({ STRIPE_WEBHOOK_SECRET_PREVIOUS: WH_TEST })
    ).toBe(WH_TEST)
    expect(stripeWebhookSecretPrevious({})).toBeUndefined()
    expect(
      stripeWebhookSecretPrevious({
        STRIPE_WEBHOOK_SECRET_PREVIOUS: WH_TEST,
        STRIPE_LIVE_SECRET_KEY: SK_LIVE,
      })
    ).toBeUndefined()
    const saved = process.env.STRIPE_WEBHOOK_SECRET_PREVIOUS
    delete process.env.STRIPE_WEBHOOK_SECRET_PREVIOUS
    expect(stripeWebhookSecretPrevious()).toBeUndefined()
    expect(stripeWebhookSecret()).toBe(
      process.env.STRIPE_LIVE_SECRET_KEY
        ? process.env.STRIPE_LIVE_WEBHOOK_SECRET || undefined
        : process.env.STRIPE_WEBHOOK_SECRET || undefined
    )
    if (saved !== undefined) process.env.STRIPE_WEBHOOK_SECRET_PREVIOUS = saved
  })

  it("isLiveStripeKey: any live key kind, trimmed; nothing else", () => {
    expect(isLiveStripeKey(SK_LIVE)).toBe(true)
    expect(isLiveStripeKey("  " + SK_LIVE)).toBe(true)
    expect(isLiveStripeKey("pk" + L + "x")).toBe(true)
    expect(isLiveStripeKey("sk_test_x")).toBe(false)
    expect(isLiveStripeKey(42)).toBe(false)
    expect(isLiveStripeKey(undefined)).toBe(false)
  })

  it("activeStripeKey reads process.env by default", () => {
    const keys = ["STRIPE_TEST_SECRET_KEY", "STRIPE_LIVE_SECRET_KEY"] as const
    const saved = keys.map((k) => process.env[k])
    keys.forEach((k) => delete process.env[k])
    try {
      expect(activeStripeKey()).toEqual({
        name: "STRIPE_TEST_SECRET_KEY",
        key: undefined,
      })
    } finally {
      keys.forEach((k, i) => {
        if (saved[i] !== undefined) process.env[k] = saved[i]
      })
    }
  })

  it("L7: the webhook secret follows the provider key mode and never falls back", () => {
    expect(stripeWebhookSecret({ STRIPE_WEBHOOK_SECRET: WH_TEST })).toBe(
      WH_TEST
    )
    expect(
      stripeWebhookSecret({
        STRIPE_WEBHOOK_SECRET: WH_TEST,
        STRIPE_LIVE_SECRET_KEY: SK_LIVE,
      })
    ).toBeUndefined()
    expect(
      stripeWebhookSecret({
        STRIPE_WEBHOOK_SECRET: WH_TEST,
        STRIPE_LIVE_SECRET_KEY: SK_LIVE,
        STRIPE_LIVE_WEBHOOK_SECRET: WH_LIVE,
      })
    ).toBe(WH_LIVE)
  })

  it("info 11: the boot scan finds a live key wrapped in quotes or embedded in a value", () => {
    expect(containsLiveStripeKey(`"${SK_LIVE}"`)).toBe(true)
    expect(containsLiveStripeKey(`key=${PK_LIVE}`)).toBe(true)
    expect(containsLiveStripeKey(`x${SK_LIVE}`)).toBe(false)
    expect(containsLiveStripeKey(SK_TEST)).toBe(false)
    const log = quiet()
    expect(() =>
      assertStripeKeysForBoot({ SOME_CONFIG: `"${PK_LIVE}"` }, log)
    ).toThrow(/refusing to start/)
    expect(log.error.mock.calls.flat().join("\n")).toContain("SOME_CONFIG")
    expect(() => assertNoLiveStripeKeys({ X: ` ${SK_LIVE}` })).toThrow()
  })
})
