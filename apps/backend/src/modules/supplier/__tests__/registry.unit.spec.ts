import { acmeTestSupplier } from "../../../lib/supplier/connectors/examples/acme-test"
import {
  applySyncAttempt,
  checkTransition,
  fromRow,
  prepareCreate,
  prepareUpdate,
  secretRefs,
  secretStatus,
  SupplierRegistryError,
  toRow,
} from "../registry"
import { urlProblem } from "../schema"

/** A valid create request (what an operator would POST). */
function createInput(over: Record<string, unknown> = {}) {
  const s = acmeTestSupplier("https://api.acme.example.test")
  const {
    status,
    health,
    last_attempted_sync_at,
    last_successful_sync_at,
    created_at,
    updated_at,
    ...input
  } = s
  ;(void status,
    health,
    last_attempted_sync_at,
    last_successful_sync_at,
    created_at,
    updated_at)
  return { ...input, ...over } as Record<string, unknown>
}

function issues(fn: () => unknown): string[] {
  try {
    fn()
  } catch (e) {
    if (e instanceof SupplierRegistryError)
      return e.issues.map((i) => `${i.path}: ${i.message}`)
    throw e
  }
  return []
}

describe("supplier registry: create", () => {
  it("accepts the example supplier and starts it as configured/unknown", () => {
    const c = prepareCreate(createInput())
    expect(c).toMatchObject({
      id: "acme-test",
      status: "configured",
      health: "unknown",
      last_attempted_sync_at: {},
      external_account_ref: null,
    })
  })

  it("fills list and schedule defaults", () => {
    const { markets, currencies, categories, schedule, ...rest } = createInput()
    ;(void markets, currencies, categories, schedule)
    const c = prepareCreate({
      ...rest,
      mapping: { ...(rest.mapping as object) },
    })
    expect(c).toMatchObject({
      markets: [],
      currencies: [],
      categories: [],
      schedule: {},
    })
  })

  it.each([
    ["unknown top-level field", { password: "x" }],
    ["status set on create", { status: "active" }],
    ["bad id", { id: "Acme_Test" }],
    ["one-character id", { id: "a" }],
    [
      "secret value instead of ref",
      { auth: { method: "bearer", secret_ref: "sk_live_abc" } },
    ],
    [
      "unknown auth field",
      { auth: { method: "bearer", secret_ref: "SUPPLIER_X", token: "abc" } },
    ],
    [
      "forbidden header",
      {
        auth: {
          method: "api_key_header",
          header: "Cookie",
          secret_ref: "SUPPLIER_X",
        },
      },
    ],
    ["lower-case currency", { currencies: ["eur"] }],
    ["duplicate market", { markets: ["DE", "DE"] }],
    [
      "rate limit too high",
      { rate_limit: { requests_per_minute: 601, max_concurrent: 1 } },
    ],
    [
      "concurrency too high",
      { rate_limit: { requests_per_minute: 60, max_concurrent: 5 } },
    ],
    ["schedule too often", { schedule: { stock: { every_minutes: 5 } } }],
    ["credential-looking account ref", { external_account_ref: "sk_test_123" }],
    ["long token as account ref", { external_account_ref: "A".repeat(40) }],
    ["control chars in name", { name: "Acme\u0007" }],
  ])("rejects %s", (_n, over) => {
    expect(
      issues(() => prepareCreate(createInput(over))).length
    ).toBeGreaterThan(0)
  })

  it("binds secret refs to the supplier id and keeps id prefixes unambiguous (AG8-31, AG8-32)", () => {
    const bearer = (ref: string) => ({
      auth: { method: "bearer", secret_ref: ref },
    })
    expect(
      issues(() =>
        prepareCreate(createInput(bearer("SUPPLIER_ACME_TEST__TOKEN")))
      )
    ).toEqual([])
    for (const ref of [
      "SUPPLIER_OTHER__TOKEN",
      "SUPPLIER_ACME_TEST_TOKEN",
      "SUPPLIER_ACME_TEST___TOKEN",
      "SUPPLIER_ACME_TEST__API__TOKEN",
      "SUPPLIER_API_HOSTS",
    ]) {
      expect(issues(() => prepareCreate(createInput(bearer(ref))))).toEqual([
        expect.stringMatching(
          /^auth: secret refs must be named SUPPLIER_ACME_TEST__/
        ),
      ])
    }
    expect(
      issues(() =>
        prepareCreate(
          createInput({
            auth: {
              method: "basic",
              username_ref: "SUPPLIER_ACME_TEST__U",
              secret_ref: "SUPPLIER_OTHER__P",
            },
          })
        )
      )
    ).not.toEqual([])
    for (const id of ["acme--test", "acme-", "acme--x"]) {
      expect(issues(() => prepareCreate(createInput({ id })))).toEqual(
        expect.arrayContaining([expect.stringMatching(/^id:/)])
      )
    }
  })

  it("rejects bad mapping keys, reserved keys and prototype paths", () => {
    const m = (fields: Record<string, string>) => ({
      mapping: { ...(createInput().mapping as object), fields },
    })
    expect(
      issues(() => prepareCreate(createInput(m({ nonsense: "x" }))))
    ).not.toEqual([])
    expect(
      issues(() => prepareCreate(createInput(m({ "@evil": "x" }))))
    ).not.toEqual([])
    expect(
      issues(() => prepareCreate(createInput(m({ brand: "a.__proto__.b" }))))
    ).not.toEqual([])
    expect(
      issues(() =>
        prepareCreate(
          createInput(
            m({ "option.Farbe": "c", "attr.Größe": "g", "@items": "$.data" })
          )
        )
      )
    ).toEqual([])
  })

  it("rejects unsafe URLs and paths", () => {
    const rest = (over: Record<string, unknown>) => ({
      mapping: {
        ...(createInput().mapping as any),
        rest: { ...(createInput().mapping as any).rest, ...over },
      },
    })
    for (const over of [
      { base_url: "http://api.acme.example.test" },
      { base_url: "https://u:p@api.acme.example.test" },
      { base_url: "https://api.acme.example.test/?api_key=1" },
      { products_path: "//evil.example.test/x" },
      { products_path: "/v1/../admin" },
      { products_path: "https://evil.example.test/" },
      { timeout_ms: 200_000 },
      { pagination: { type: "page" } },
    ]) {
      expect(issues(() => prepareCreate(createInput(rest(over))))).not.toEqual(
        []
      )
    }
    expect(urlProblem("https://feeds.example.test/f.csv?lang=de")).toBeNull()
    expect(urlProblem("https://feeds.example.test/f.csv#x")).toMatch(/fragment/)
    expect(
      urlProblem("https://feeds.example.test/f.csv?access_token=1")
    ).toMatch(/credentials/)
    expect(urlProblem("nope")).toMatch(/absolute/)
    // Test-only localhost exception mirrors the HTTP client's.
    const saved = { ...process.env }
    process.env.NODE_ENV = "test"
    process.env.SUPPLIER_TEST_ALLOW_LOCALHOST = "1"
    expect(urlProblem("http://127.0.0.1:9000/v1")).toBeNull()
    expect(urlProblem("http://localhost:9000/v1")).toMatch(/https/)
    delete process.env.SUPPLIER_TEST_ALLOW_LOCALHOST
    expect(urlProblem("http://127.0.0.1:9000/v1")).toMatch(/https/)
    process.env = saved
  })

  it("enforces cross-field rules", () => {
    const csv = {
      integration_type: "csv_feed",
      mapping: { ...(createInput().mapping as any), rest: undefined },
    }
    const caps = createInput().capabilities as Record<string, boolean>
    expect(
      issues(() => prepareCreate(createInput({ integration_type: "csv_feed" })))
    ).toContain("mapping.rest: only for rest_api")
    expect(issues(() => prepareCreate(createInput(csv)))).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^capabilities.product_updates/),
        expect.stringMatching(/^auth:/),
      ])
    )
    expect(
      issues(() =>
        prepareCreate(
          createInput({
            mapping: { ...(createInput().mapping as any), rest: undefined },
          })
        )
      )
    ).toContain("mapping.rest: required for rest_api")
    expect(
      issues(() =>
        prepareCreate(createInput({ feed: { kind: "file", path: "a.csv" } }))
      )
    ).toEqual([expect.stringMatching(/^feed:/)])
    expect(
      issues(() =>
        prepareCreate(createInput({ capabilities: { ...caps, stock: false } }))
      )
    ).toEqual([expect.stringMatching(/stock_full_snapshot/)])
    expect(
      issues(() =>
        prepareCreate(
          createInput({
            capabilities: {
              ...caps,
              prices: false,
              prices_full_snapshot: true,
            },
          })
        )
      )
    ).toEqual([expect.stringMatching(/prices_full_snapshot/)])
    expect(
      issues(() =>
        prepareCreate(
          createInput({ capabilities: { ...caps, metadata: true } })
        )
      )
    ).toEqual([expect.stringMatching(/metadata/)])
    const noPaths = {
      ...(createInput().mapping as any).rest,
      products_path: undefined,
      stock_path: undefined,
      prices_path: undefined,
      updates_path: undefined,
    }
    expect(
      issues(() =>
        prepareCreate(
          createInput({
            mapping: { ...(createInput().mapping as any), rest: noPaths },
          })
        )
      )
    ).toEqual([expect.stringMatching(/at least one/)])
  })

  it("rejects file paths that escape", () => {
    for (const path of [
      "../x.csv",
      "/etc/passwd",
      "a/../../b",
      "a//b",
      "./a",
    ]) {
      const input = createInput({
        integration_type: "csv_feed",
        auth: { method: "none" },
        feed: { kind: "file", path },
        capabilities: {
          ...(createInput().capabilities as object),
          product_updates: false,
        },
        mapping: { ...(createInput().mapping as any), rest: undefined },
      })
      expect(issues(() => prepareCreate(input))).toEqual([
        expect.stringMatching(/^feed.path/),
      ])
    }
  })
})

describe("supplier registry: update, status, sync attempts, secrets", () => {
  const existing = () => prepareCreate(createInput())

  it("merges an update and never changes the id", () => {
    const u = prepareUpdate(existing(), {
      name: "Renamed",
      external_account_ref: "ACC-1",
    })
    expect(u).toMatchObject({
      id: "acme-test",
      name: "Renamed",
      external_account_ref: "ACC-1",
    })
    expect(prepareUpdate(u, { name: "Again" }).external_account_ref).toBe(
      "ACC-1"
    )
    expect(
      issues(() => prepareUpdate(existing(), { id: "other" }))
    ).not.toEqual([])
    expect(
      issues(() => prepareUpdate(existing(), { status: "active" }))
    ).not.toEqual([])
    expect(issues(() => prepareUpdate(existing(), {}))).not.toEqual([])
    expect(
      issues(() => prepareUpdate(existing(), { integration_type: "csv_feed" }))
    ).not.toEqual([]) // AG8-33: the secret_ref binding is checked on update too.
    for (const secret_ref of [
      "SUPPLIER_OTHER__API_KEY",
      "SUPPLIER_ACME_TEST__API__KEY",
    ]) {
      expect(
        issues(() =>
          prepareUpdate(existing(), {
            auth: { method: "bearer", secret_ref },
          })
        )
      ).toEqual([
        expect.stringMatching(
          /^auth: secret refs must be named SUPPLIER_ACME_TEST__/
        ),
      ])
    }
    expect(
      issues(() =>
        prepareUpdate(existing(), {
          auth: { method: "bearer", secret_ref: "SUPPLIER_ACME_TEST__TOKEN" },
        })
      )
    ).toEqual([])
  })

  it("allows only the documented status transitions", () => {
    expect(checkTransition("configured", "active", "operator")).toBe("active")
    expect(checkTransition("active", "paused", "operator")).toBe("paused")
    expect(checkTransition("active", "active", "operator")).toBe("active")
    expect(checkTransition("active", "failing", "orchestrator")).toBe("failing")
    expect(checkTransition("failing", "active", "orchestrator")).toBe("active")
    expect(checkTransition("disabled", "active", "operator")).toBe("active")
    for (const [from, to, actor] of [
      ["active", "failing", "operator"],
      ["active", "configured", "operator"],
      ["paused", "failing", "orchestrator"],
      ["configured", "paused", "operator"],
      ["disabled", "active", "orchestrator"],
    ] as const) {
      expect(() => checkTransition(from, to, actor)).toThrow(
        expect.objectContaining({ code: "invalid_transition" })
      )
    }
    expect(() => checkTransition("active", "gone", "operator")).toThrow(
      expect.objectContaining({ code: "invalid" })
    )
  })

  it("records sync attempts per domain and never moves times backwards", () => {
    let s = existing()
    s = {
      ...s,
      ...applySyncAttempt(s, "stock", {
        attempted_at: "2026-11-28T10:00:00Z",
        succeeded: true,
        health: "healthy",
      }),
    }
    s = {
      ...s,
      ...applySyncAttempt(s, "stock", {
        attempted_at: "2026-11-28T11:00:00Z",
        succeeded: false,
        health: "degraded",
      }),
    }
    s = {
      ...s,
      ...applySyncAttempt(s, "catalogue", {
        attempted_at: "2026-11-28T09:00:00+01:00",
        succeeded: true,
        health: "degraded",
      }),
    }
    expect(s.last_attempted_sync_at).toEqual({
      stock: "2026-11-28T11:00:00.000Z",
      catalogue: "2026-11-28T08:00:00.000Z",
    })
    expect(s.last_successful_sync_at).toEqual({
      stock: "2026-11-28T10:00:00.000Z",
      catalogue: "2026-11-28T08:00:00.000Z",
    })
    const older = applySyncAttempt(s, "stock", {
      attempted_at: "2026-11-28T01:00:00Z",
      succeeded: true,
      health: "healthy",
    })
    expect(older.last_attempted_sync_at.stock).toBe("2026-11-28T11:00:00.000Z")
    expect(older.last_successful_sync_at.stock).toBe("2026-11-28T10:00:00.000Z")
    expect(() =>
      applySyncAttempt(s, "orders", {
        attempted_at: "2026-11-28T01:00:00Z",
        succeeded: true,
        health: "healthy",
      })
    ).toThrow()
    expect(() =>
      applySyncAttempt(s, "stock", {
        attempted_at: "yesterday",
        succeeded: true,
        health: "healthy",
      })
    ).toThrow()
  })

  it("reports which secret refs are set, never the values", () => {
    const env = { SUPPLIER_ACME_TEST__API_KEY: "zqv6", SUPPLIER_U: "" }
    expect(secretStatus(existing(), env)).toEqual({
      SUPPLIER_ACME_TEST__API_KEY: true,
    })
    expect(JSON.stringify(secretStatus(existing(), env))).not.toContain("zqv6")
    expect(
      secretStatus(
        {
          auth: {
            method: "basic",
            username_ref: "SUPPLIER_U",
            secret_ref: "SUPPLIER_P",
          },
        },
        env
      )
    ).toEqual({ SUPPLIER_U: false, SUPPLIER_P: false })
    expect(secretStatus({ auth: { method: "none" } }, env)).toEqual({})
    expect(secretRefs({ method: "bearer", secret_ref: "SUPPLIER_B" })).toEqual([
      "SUPPLIER_B",
    ])
    expect(
      secretStatus({ auth: { method: "bearer", secret_ref: "SUPPLIER_B" } })
    ).toEqual({ SUPPLIER_B: false })
  })

  it("round-trips rows and refuses corrupt rows", () => {
    const row = {
      ...toRow(existing()),
      created_at: new Date("2026-11-28T00:00:00Z"),
      updated_at: "2026-11-28T01:00:00Z",
      deleted_at: null,
    }
    const back = fromRow(row)
    expect(back).toMatchObject({
      id: "acme-test",
      created_at: "2026-11-28T00:00:00.000Z",
      updated_at: "2026-11-28T01:00:00Z",
    })
    expect(() =>
      fromRow({
        ...row,
        auth: { method: "bearer", secret_ref: "plain-secret" },
      })
    ).toThrow(SupplierRegistryError)
  })
})
