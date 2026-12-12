import { acRequest, type AcRequest, type FetchLike } from "./ac-api"

/**
 * Capability check (brief AG-015-01 item 2). A page for a route that may not
 * be merged yet calls a read route first: 404 means "not available yet",
 * any other answer from the backend means the route exists. A 400 (missing
 * or wrong store scope) or 403 still proves the route is there.
 */
export type Capability = "available" | "unavailable" | "error"

export function capabilityFromStatus(status: number): Capability {
  if (status === 404) return "unavailable"
  if (status === 0 || status >= 500) return "error"
  return "available"
}

/** Wave 2 areas of the control centre and the read route each page probes. */
export type Wave2Area = {
  key:
    | "post-purchase"
    | "order-ops"
    | "pricing"
    | "marketing"
    | "stores"
    | "commerce-ceo"
  /** Read route that answers GET once the package is merged. */
  probe: string
  /** Where the probe path comes from (route seen on the worker branch, or a GUESS). */
  source: "worker_branch" | "guess"
  /** How the store scope is sent: wave 2 rule (contract 12) is the query. */
  storeScope: "query" | "none"
}

export const WAVE2_AREAS: readonly Wave2Area[] = [
  {
    key: "post-purchase",
    probe: "/admin/ac/post-purchase/refunds",
    source: "worker_branch",
    storeScope: "query",
  },
  // GUESS: AG-009-04 (head 8008d8b) has no admin read route; adjust when one exists.
  {
    key: "order-ops",
    probe: "/admin/ac/order-ops/orders",
    source: "guess",
    storeScope: "query",
  },
  {
    key: "pricing",
    probe: "/admin/ac/pricing/proposals",
    source: "worker_branch",
    storeScope: "query",
  },
  {
    key: "marketing",
    probe: "/admin/ac/marketing/campaigns",
    source: "worker_branch",
    storeScope: "query",
  },
  // AG-014-01 (head 86a6f77): GET /admin/ac/store-registry?status&limit&offset, no store scope
  // (moved in INT-W2-B; PROMPT-007 owns /admin/ac/stores).
  {
    key: "stores",
    probe: "/admin/ac/store-registry",
    source: "worker_branch",
    storeScope: "none",
  },
  {
    key: "commerce-ceo",
    probe: "/admin/ac/commerce-ceo/state",
    source: "worker_branch",
    storeScope: "query",
  },
] as const

export function wave2Area(key: string): Wave2Area | undefined {
  return WAVE2_AREAS.find((a) => a.key === key)
}

export function probeRequest(area: Wave2Area, storeId?: string): AcRequest {
  return {
    method: "GET",
    path: area.probe,
    query: {
      // GET /admin/ac/stores takes no query at all (strict schema, 400 otherwise).
      ...(area.key === "stores" ? {} : { limit: 20 }),
      ...(area.storeScope === "query" && storeId ? { store_id: storeId } : {}),
    },
  }
}

export type ProbeResult = {
  capability: Capability
  status: number
  /** The probe answer when available and 2xx (shown read-only). */
  data?: unknown
  code?: string
  checked_at: string
}

export async function checkCapability(
  req: AcRequest,
  opts: { fetch?: FetchLike; base?: string; now?: () => Date } = {}
): Promise<ProbeResult> {
  const r = await acRequest<unknown>(req, opts)
  const checked_at = (opts.now?.() ?? new Date()).toISOString()
  if (r.ok)
    return {
      capability: "available",
      status: r.status,
      data: r.data,
      checked_at,
    }
  return {
    capability: capabilityFromStatus(r.status),
    status: r.status,
    code: r.code,
    checked_at,
  }
}

/**
 * The first array of objects in a probe answer, for the generic read-only
 * table: `{refunds: [...], count}` gives the refunds. Only scalar columns.
 */
export function firstRowList(
  data: unknown,
  maxColumns = 8
):
  | { key: string; columns: string[]; rows: Record<string, string>[] }
  | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue
    const objects = value.filter(
      (v): v is Record<string, unknown> =>
        !!v && typeof v === "object" && !Array.isArray(v)
    )
    if (objects.length !== value.length) continue
    const columns: string[] = []
    for (const o of objects) {
      for (const [c, v] of Object.entries(o)) {
        if (columns.length >= maxColumns) break
        if (
          !columns.includes(c) &&
          (v === null || ["string", "number", "boolean"].includes(typeof v))
        ) {
          columns.push(c)
        }
      }
    }
    const rows = objects.map((o) =>
      Object.fromEntries(
        columns.map((c) => {
          const v = o[c]
          return [
            c,
            v === null || v === undefined
              ? ""
              : typeof v === "object"
                ? ""
                : String(v),
          ]
        })
      )
    )
    return { key, columns, rows }
  }
  return undefined
}
