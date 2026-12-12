import {
  acRequest,
  acRequestOrThrow,
  AcRequestError,
  assertAdminPath,
  buildUrl,
  seg,
  type FetchLike,
} from "../ac-api"

type Call = { url: string; init: Parameters<FetchLike>[1] }

function fakeFetch(
  status: number,
  body: unknown,
  contentType = "application/json"
) {
  const calls: Call[] = []
  const fn: FetchLike = async (url, init) => {
    calls.push({ url, init })
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: {
        get: (n: string) =>
          n.toLowerCase() === "content-type" ? contentType : null,
      },
      text: async () =>
        typeof body === "string" ? body : JSON.stringify(body),
    }
  }
  return { fn, calls }
}

describe("ac-api", () => {
  it("builds URLs with only set query values", () => {
    expect(
      buildUrl("http://b/", "/admin/ac/exceptions", {
        store_id: "sc_1",
        status: undefined,
        kind: "",
        limit: 5,
        x: null,
      })
    ).toBe("http://b/admin/ac/exceptions?store_id=sc_1&limit=5")
    expect(buildUrl("", "/admin/ac/x")).toBe("/admin/ac/x")
  })

  it("refuses paths outside our admin routes", () => {
    for (const p of [
      "/admin/ac/../auth",
      "https://evil.example/admin/ac/x",
      "/store/ac/x",
      "/admin/ac//x",
      "/admin/users",
    ]) {
      expect(() => assertAdminPath(p)).toThrow()
    }
    expect(assertAdminPath("/admin/sales-channels")).toBe(
      "/admin/sales-channels"
    )
    expect(assertAdminPath("/admin/ac/finance/entries.csv")).toBe(
      "/admin/ac/finance/entries.csv"
    )
  })

  it("only accepts route-safe ids as path segments", () => {
    expect(seg("exc_01ABC-x")).toBe("exc_01ABC-x")
    expect(() => seg("../x")).toThrow()
    expect(() => seg("a/b")).toThrow()
    expect(() => seg("")).toThrow()
  })

  it("sends GET with the session cookie and parses JSON", async () => {
    const f = fakeFetch(200, { exceptions: [], count: 0 })
    const r = await acRequest(
      {
        method: "GET",
        path: "/admin/ac/exceptions",
        query: { store_id: "sc_1" },
        headers: { "x-ac-store-id": "sc_1" },
      },
      { fetch: f.fn, base: "" }
    )
    expect(r).toEqual({
      ok: true,
      status: 200,
      data: { exceptions: [], count: 0 },
    })
    expect(f.calls[0].url).toBe("/admin/ac/exceptions?store_id=sc_1")
    expect(f.calls[0].init).toEqual({
      method: "GET",
      headers: { accept: "application/json", "x-ac-store-id": "sc_1" },
      body: undefined,
      credentials: "include",
    })
  })

  it("sends POST bodies as JSON exactly as built", async () => {
    const f = fakeFetch(201, { event: { id: "e1" } })
    const body = { store_id: "sc_1", note_code: "investigated" }
    await acRequest(
      { method: "POST", path: "/admin/ac/exceptions/x1/note", body },
      { fetch: f.fn, base: "" }
    )
    expect(f.calls[0].init.body).toBe(JSON.stringify(body))
    expect(f.calls[0].init.headers["content-type"]).toBe("application/json")
    const g = fakeFetch(200, {})
    await acRequest(
      { method: "POST", path: "/admin/ac/x" },
      { fetch: g.fn, base: "" }
    )
    expect(g.calls[0].init.body).toBe("{}")
  })

  it("keeps the backend's {code, message} on errors", async () => {
    const f = fakeFetch(403, {
      code: "approval_required",
      message: "needs approval",
    })
    expect(
      await acRequest(
        { method: "POST", path: "/admin/ac/x", body: {} },
        { fetch: f.fn, base: "" }
      )
    ).toEqual({
      ok: false,
      status: 403,
      code: "approval_required",
      message: "needs approval",
      // the whole JSON body stays, so the page can list gate reasons
      body: { code: "approval_required", message: "needs approval" },
    })
  })

  it("maps Medusa's {type} errors, HTML 404s, odd codes and network errors", async () => {
    const medusa = fakeFetch(401, {
      type: "unauthorized",
      message: "Unauthorized",
    })
    expect(
      await acRequest(
        { method: "GET", path: "/admin/ac/x" },
        { fetch: medusa.fn, base: "" }
      )
    ).toMatchObject({ status: 401, code: "unauthorized" })
    const html = fakeFetch(404, "<html>Cannot GET</html>", "text/html")
    expect(
      await acRequest(
        { method: "GET", path: "/admin/ac/x" },
        { fetch: html.fn, base: "" }
      )
    ).toEqual({ ok: false, status: 404, code: "http_404", message: "" })
    const odd = fakeFetch(409, { code: "Bad Code!", message: 7 })
    expect(
      await acRequest(
        { method: "GET", path: "/admin/ac/x" },
        { fetch: odd.fn, base: "" }
      )
    ).toMatchObject({ ok: false, status: 409, code: "http_409", message: "" })
    const broken = fakeFetch(500, "{not json")
    expect(
      await acRequest(
        { method: "GET", path: "/admin/ac/x" },
        { fetch: broken.fn, base: "" }
      )
    ).toMatchObject({ status: 500, code: "http_500" })
    const down: FetchLike = async () => {
      throw new Error("ECONNREFUSED")
    }
    expect(
      await acRequest(
        { method: "GET", path: "/admin/ac/x" },
        { fetch: down, base: "" }
      )
    ).toMatchObject({ ok: false, status: 0, code: "network_error" })
  })

  it("returns text for non-JSON success (CSV) and {} for empty JSON", async () => {
    const csv = fakeFetch(
      200,
      "id,kind\n1,adjustment\n",
      "text/csv; charset=utf-8"
    )
    expect(
      await acRequest<string>(
        { method: "GET", path: "/admin/ac/finance/entries.csv" },
        { fetch: csv.fn, base: "" }
      )
    ).toEqual({ ok: true, status: 200, data: "id,kind\n1,adjustment\n" })
    const empty = fakeFetch(200, "")
    expect(
      await acRequest(
        { method: "GET", path: "/admin/ac/x" },
        { fetch: empty.fn, base: "" }
      )
    ).toEqual({ ok: true, status: 200, data: {} })
  })

  it("never sends a refused path", async () => {
    const f = fakeFetch(200, {})
    const r = await acRequest(
      { method: "GET", path: "https://evil.example/x" },
      { fetch: f.fn, base: "" }
    )
    expect(r).toMatchObject({ ok: false, status: 0, code: "invalid_path" })
    expect(f.calls).toHaveLength(0)
  })

  it("acRequestOrThrow throws AcRequestError with status and code", async () => {
    const ok = fakeFetch(200, { a: 1 })
    expect(
      await acRequestOrThrow(
        { method: "GET", path: "/admin/ac/x" },
        { fetch: ok.fn, base: "" }
      )
    ).toEqual({ a: 1 })
    const bad = fakeFetch(400, {
      code: "invalid_request",
      message: "store_id: required",
    })
    await expect(
      acRequestOrThrow(
        { method: "GET", path: "/admin/ac/x" },
        { fetch: bad.fn, base: "" }
      )
    ).rejects.toMatchObject({
      name: "AcRequestError",
      status: 400,
      code: "invalid_request",
      message: "store_id: required",
    })
    expect(
      new AcRequestError({ ok: false, status: 1, code: "c", message: "m" })
    ).toBeInstanceOf(Error)
  })

  it("uses global fetch and same origin by default", async () => {
    const f = fakeFetch(200, {})
    const prev = (globalThis as { fetch?: unknown }).fetch
    ;(globalThis as { fetch?: unknown }).fetch = f.fn
    try {
      await acRequest({ method: "GET", path: "/admin/ac/x" })
      expect(f.calls[0].url).toBe("/admin/ac/x")
    } finally {
      ;(globalThis as { fetch?: unknown }).fetch = prev
    }
  })
})
