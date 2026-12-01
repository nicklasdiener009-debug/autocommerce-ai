import {
  ConnectorError,
  type Capabilities,
  type Checkpoint,
  type ConnectorContext,
  type Page,
  type PriceSource,
  type ProductSource,
  type ProductUpdateSource,
  type RawRecord,
  type RestConfig,
  type StockSource,
  type SupplierConfig,
  type SupplierConnector,
} from "../contract"
import { expectContentType, parseJsonSafe } from "../http"
import { authHeaders } from "./auth"
import { checkConnection, NO_CAPABILITIES } from "./common"
import { generatedAt, itemsAt } from "./json-feed"
import { getPath } from "./paths"

/**
 * Generic `rest_api` connector (supplier-pipeline.md section 5.2), configured
 * by `mapping.rest`. Every request goes through the safe HTTP client with the
 * `api` allow-list. Pagination types: none, page, offset, cursor, link (next
 * URL must stay on the base URL's origin). The cursor handed to the caller is
 * opaque: it carries the position plus page and item counts so `max_pages`
 * and `max_items` hold across calls and resumes.
 */

/** Query names that suggest a credential (same rule as the registry's URL check). */
const CREDENTIAL_PARAM =
  /(^|[_-])(key|apikey|api_key|token|secret|password|passwd|pwd|auth|signature|sig|credential)s?($|[_-])/i

export const REST_DEFAULTS = { max_pages: 1000, max_items: 50_000 } as const

type Endpoint = "products" | "updates" | "stock" | "prices"

/** Opaque cursor state. `v`: page number, offset, token or next URL. */
type CursorState = { v: string; p: number; n: number; s?: string; t?: string }

export function encodeCursor(c: CursorState): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url")
}

export function decodeCursor(raw: string): CursorState {
  if (raw.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw new ConnectorError("config_invalid", "cursor is not valid")
  }
  let c: unknown
  try {
    c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))
  } catch {
    throw new ConnectorError("config_invalid", "cursor is not valid")
  }
  const o = c as Record<string, unknown>
  const okNum = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0
  if (
    !o ||
    typeof o !== "object" ||
    typeof o.v !== "string" ||
    o.v.length > 2048 ||
    !okNum(o.p) ||
    !okNum(o.n) ||
    (o.s !== undefined && typeof o.s !== "string") ||
    (o.t !== undefined && typeof o.t !== "string")
  ) {
    throw new ConnectorError("config_invalid", "cursor is not valid")
  }
  return {
    v: o.v,
    p: o.p as number,
    n: o.n as number,
    s: o.s as string | undefined,
    t: o.t as string | undefined,
  }
}

export function restCapabilities(
  declared: Capabilities,
  rest: RestConfig | undefined
): Capabilities {
  if (!rest) return { ...NO_CAPABILITIES }
  return {
    ...NO_CAPABILITIES,
    products: declared.products && !!rest.products_path,
    product_updates:
      declared.product_updates &&
      !!rest.updated_since_param &&
      !!(rest.updates_path ?? rest.products_path),
    stock: declared.stock && !!rest.stock_path,
    stock_full_snapshot:
      declared.stock && declared.stock_full_snapshot && !!rest.stock_path,
    prices: declared.prices && !!rest.prices_path,
    prices_full_snapshot:
      declared.prices && declared.prices_full_snapshot && !!rest.prices_path,
    content: declared.content && !!rest.products_path,
    images: declared.images && !!rest.products_path,
  }
}

function endpointPath(rest: RestConfig, e: Endpoint): string {
  const p =
    e === "products"
      ? rest.products_path
      : e === "updates"
        ? (rest.updates_path ?? rest.products_path)
        : e === "stock"
          ? rest.stock_path
          : rest.prices_path
  if (!p)
    throw new ConnectorError(
      "capability_missing",
      `no ${e} endpoint configured`
    )
  return p
}

/** base_url + endpoint path, always on the base URL's origin. */
export function endpointUrl(rest: RestConfig, path: string): URL {
  let base: URL
  try {
    base = new URL(rest.base_url)
  } catch {
    throw new ConnectorError("config_invalid", "base_url is invalid")
  }
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("..")) {
    throw new ConnectorError("config_invalid", "endpoint path is invalid")
  }
  const url = new URL(base.toString())
  url.pathname = base.pathname.replace(/\/+$/, "") + path
  if (url.origin !== base.origin)
    throw new ConnectorError("config_invalid", "endpoint leaves base_url")
  return url
}

export function createRestApiConnector(
  supplier: SupplierConfig
): SupplierConnector &
  Partial<ProductSource & ProductUpdateSource & StockSource & PriceSource> {
  const rest = supplier.mapping.rest
  const caps = restCapabilities(supplier.capabilities, rest)

  function cfg(ctx: ConnectorContext): RestConfig {
    const r = ctx.supplier.mapping.rest
    if (!r)
      throw new ConnectorError(
        "config_invalid",
        "mapping.rest is required for rest_api"
      )
    return r
  }

  async function getJson(ctx: ConnectorContext, url: URL): Promise<unknown> {
    const r = cfg(ctx)
    const res = await ctx.http.get(
      {
        url: url.toString(),
        headers: authHeaders(ctx),
        ...(r.timeout_ms ? { timeout_ms: r.timeout_ms } : {}),
      },
      "api"
    )
    expectContentType(res, "json")
    return parseJsonSafe(res.body, "invalid_response")
  }

  /** Fetches one page of an endpoint. */
  async function fetchPage(
    ctx: ConnectorContext,
    endpoint: Endpoint,
    cursor: string | undefined,
    extraParams: Record<string, string>,
    emptyIsError: boolean,
    carry: { s?: string; t?: string } = {}
  ): Promise<Page<RawRecord> & { state?: CursorState; last: boolean }> {
    const r = cfg(ctx)
    const maxPages = r.max_pages ?? REST_DEFAULTS.max_pages
    const maxItems = r.max_items ?? REST_DEFAULTS.max_items
    const state = cursor !== undefined ? decodeCursor(cursor) : undefined
    const pagesDone = state?.p ?? 0
    const itemsDone = state?.n ?? 0
    if (pagesDone >= maxPages) {
      throw new ConnectorError(
        "pagination_limit",
        `more than ${maxPages} pages`
      )
    }
    const s = state?.s ?? carry.s
    const t = state?.t ?? carry.t
    const pg = r.pagination

    let url: URL
    if (pg.type === "link" && state) {
      const base = endpointUrl(r, endpointPath(r, endpoint))
      try {
        url = new URL(state.v, base)
      } catch {
        throw new ConnectorError("invalid_response", "next link is invalid")
      }
      if (url.origin !== base.origin) {
        throw new ConnectorError(
          "host_not_allowed",
          "next link points to another host"
        )
      }
    } else {
      url = endpointUrl(r, endpointPath(r, endpoint))
      for (const [k, v] of Object.entries(extraParams))
        url.searchParams.set(k, v)
      if (pg.type === "page") {
        url.searchParams.set(pg.param, state ? state.v : "1")
        if (pg.size_param && pg.size)
          url.searchParams.set(pg.size_param, String(pg.size))
      } else if (pg.type === "offset") {
        url.searchParams.set(pg.param, state ? state.v : "0")
        url.searchParams.set(pg.size_param, String(pg.size))
      } else if (pg.type === "cursor" && state) {
        url.searchParams.set(pg.param, state.v)
      }
    }

    const body = await getJson(ctx, url)
    const items = itemsAt(body, r.items_path, endpoint)
    if (
      !state &&
      !items.length &&
      emptyIsError &&
      !ctx.supplier.mapping.empty_feed_valid
    ) {
      throw new ConnectorError(
        "empty_feed",
        `${endpoint} endpoint returned no records`
      )
    }
    const total = itemsDone + items.length
    if (total > maxItems) {
      throw new ConnectorError(
        "pagination_limit",
        `more than ${maxItems} items`
      )
    }
    // Positions continue across pages so they stay unique within a run.
    const positioned = items.map((it, i) => ({
      position: itemsDone + i + 1,
      data: it.data,
    }))

    let nextV: string | undefined
    switch (pg.type) {
      case "none":
        break
      case "page": {
        const page = state ? Number(state.v) : 1
        const full = pg.size ? items.length >= pg.size : items.length > 0
        if (items.length && full) nextV = String(page + 1)
        break
      }
      case "offset": {
        const offset = state ? Number(state.v) : 0
        if (items.length >= pg.size) nextV = String(offset + items.length)
        break
      }
      case "cursor": {
        const token = getPath(body, pg.cursor_path)
        if (typeof token === "string" && token !== "") {
          if (token.length > 1024)
            throw new ConnectorError(
              "invalid_response",
              "cursor token is too long"
            )
          if (state && token === state.v)
            throw new ConnectorError(
              "invalid_response",
              "cursor did not advance"
            )
          if (items.length) nextV = token
        } else if (token !== undefined && token !== null && token !== "") {
          throw new ConnectorError(
            "invalid_response",
            "cursor token is not a string"
          )
        }
        break
      }
      case "link": {
        const next = getPath(body, pg.next_path)
        if (typeof next === "string" && next !== "") {
          if (next.length > 2048)
            throw new ConnectorError(
              "invalid_response",
              "next link is too long"
            )
          let resolved: URL
          try {
            resolved = new URL(next, url)
          } catch {
            throw new ConnectorError("invalid_response", "next link is invalid")
          }
          if (resolved.origin !== url.origin) {
            throw new ConnectorError(
              "host_not_allowed",
              "next link points to another host"
            )
          }
          // Security review L5: next links carrying credentials would end up in
          // checkpoints and run reports; refuse them.
          for (const name of resolved.searchParams.keys()) {
            if (CREDENTIAL_PARAM.test(name)) {
              throw new ConnectorError(
                "invalid_response",
                "next link carries a credential-like parameter"
              )
            }
          }
          if (resolved.toString() === url.toString()) {
            throw new ConnectorError(
              "invalid_response",
              "next link did not advance"
            )
          }
          if (items.length) nextV = resolved.toString()
        } else if (next !== undefined && next !== null && next !== "") {
          throw new ConnectorError(
            "invalid_response",
            "next link is not a string"
          )
        }
        break
      }
    }
    const nextState =
      nextV !== undefined
        ? { v: nextV, p: pagesDone + 1, n: total, s, t }
        : undefined
    return {
      items: positioned,
      ...(nextState ? { next_cursor: encodeCursor(nextState) } : {}),
      ...(generatedAt(body, ctx.supplier.mapping.fields["@generated_at"])
        ? {
            feed_generated_at: generatedAt(
              body,
              ctx.supplier.mapping.fields["@generated_at"]
            ),
          }
        : {}),
      state: nextState,
      last: !nextState,
    }
  }

  function strip(
    p: Page<RawRecord> & { state?: CursorState; last: boolean },
    ctx: ConnectorContext
  ): Page<RawRecord> {
    const { state: _s, last: _l, ...page } = p
    return {
      ...page,
      checkpoint: {
        ...(page.next_cursor ? { cursor: page.next_cursor } : {}),
        run_id: ctx.run_id,
      },
    }
  }

  const connector: SupplierConnector &
    Partial<ProductSource & ProductUpdateSource & StockSource & PriceSource> = {
    type: "rest_api",
    capabilities: () => ({ ...caps }),
    validateConnection: (ctx) =>
      checkConnection(ctx, caps, async () => {
        const first: Endpoint | undefined = caps.products
          ? "products"
          : caps.stock
            ? "stock"
            : caps.prices
              ? "prices"
              : undefined
        if (!first)
          throw new ConnectorError("capability_missing", "no endpoint to check")
        await fetchPage(ctx, first, undefined, {}, false)
      }),
  }
  if (caps.products) {
    connector.fetchProducts = async (ctx, cursor) =>
      strip(await fetchPage(ctx, "products", cursor, {}, true), ctx)
  }
  if (caps.stock) {
    connector.fetchStock = async (ctx, cursor) =>
      strip(await fetchPage(ctx, "stock", cursor, {}, true), ctx)
  }
  if (caps.prices) {
    connector.fetchPrices = async (ctx, cursor) =>
      strip(await fetchPage(ctx, "prices", cursor, {}, true), ctx)
  }
  if (caps.product_updates) {
    /**
     * Incremental fetch from `since.since`. Intermediate checkpoints keep the
     * old `since` plus the cursor; the last page's checkpoint moves `since`
     * to this run's start time, so nothing changed during the run is missed.
     */
    connector.fetchProductUpdates = async (ctx, since: Checkpoint) => {
      const r = cfg(ctx)
      const param = r.updated_since_param as string
      let sinceIso: string | undefined
      const cursor: string | undefined = since.cursor
      if (cursor !== undefined) {
        const st = decodeCursor(cursor)
        sinceIso = st.s
      } else {
        sinceIso = since.since
      }
      if (
        !sinceIso ||
        Number.isNaN(Date.parse(sinceIso)) ||
        sinceIso.length > 40
      ) {
        throw new ConnectorError(
          "config_invalid",
          "an updated_since time is required"
        )
      }
      const startedAt =
        cursor !== undefined ? decodeCursor(cursor).t : ctx.now().toISOString()
      const page = await fetchPage(
        ctx,
        "updates",
        cursor,
        { [param]: sinceIso },
        false,
        { s: sinceIso, t: startedAt }
      )
      const { state: _s, last, ...rest } = page
      return {
        ...rest,
        checkpoint: last
          ? { since: startedAt, run_id: ctx.run_id }
          : { cursor: rest.next_cursor, since: sinceIso, run_id: ctx.run_id },
      }
    }
  }
  return connector
}
