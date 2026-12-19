import { checkTarget } from "../supplier/http/client"
import { ConnectorError } from "../supplier/contract"
import { capabilityUnsupported, SupplierOrderError } from "./errors"
import {
  ackSchema,
  fulfilmentSchema,
  parseResponse,
  snapshotSchema,
  supplierOrderRequestSchema,
  trackingSchema,
} from "./schemas"
import type {
  OrderCapability,
  SupplierFulfilment,
  SupplierOrderAck,
  SupplierOrderConnector,
  SupplierOrderRequest,
  SupplierOrderSnapshot,
  SupplierRefundInfo,
  SupplierReturnAck,
  SupplierReturnRequest,
  SupplierTracking,
} from "./types"

/**
 * BigBuy order connector (B174-08). DISABLED BY DEFAULT: nothing registers it
 * unless BIGBUY_ENABLED=1 and bigbuyConnectorFromEnv() is called by explicit
 * wiring (not done in this change). Endpoint paths and field names below are
 * UNVERIFIED (the developer docs could not be fetched from the build
 * sandbox); see docs/architecture/supplier-adapter-contract.md section 4 and
 * reports-0915/B174-08.md. They must be checked against the docs of an
 * opened account before any live use.
 *
 * Safety properties:
 * - the base URL passes checkTarget (https, 443, SUPPLIER_API_HOSTS and the
 *   supplier-scoped host), so no host from a supplier payload is ever called;
 * - no URL from a response is followed; only tracking_url text is returned and
 *   the caller checks it against the carrier allow-list;
 * - the token is read at call time through `getToken`, never stored in
 *   errors or logs; error messages carry codes only;
 * - createOrder is never retried here: after a timeout or reset the outcome is
 *   maybe_sent (not retryable) and a human or the lookup path decides;
 * - delivery address is resolved at send time by `resolveDestination`, never
 *   stored in connector state.
 */

export type BigbuyHttpRequest = {
  method: "GET" | "POST"
  url: string
  headers: Record<string, string>
  body?: string
  timeout_ms: number
}
export type BigbuyHttpResponse = { status: number; body: string }
/** POST-capable transport; production wiring must pin DNS like SafeHttpClient. */
export type BigbuyTransport = (
  req: BigbuyHttpRequest
) => Promise<BigbuyHttpResponse>

export type BigbuyDestination = {
  first_name: string
  last_name: string
  street: string
  postcode: string
  town: string
  country: string
  phone?: string
  email?: string
}

export type BigbuyDeps = {
  baseUrl: string
  getToken: () => string
  transport: BigbuyTransport
  resolveDestination: (order_ref: string) => Promise<BigbuyDestination | null>
  env?: Record<string, string | undefined>
  /** Hosts from the supplier's own config (scoped allow-list). */
  supplierHosts?: readonly string[]
  /** Carrier name BigBuy should use; from config, not from the request. */
  carrierName?: string
}

export const BIGBUY_ENV_NAMES = [
  "BIGBUY_ENABLED",
  "BIGBUY_API_BASE_URL",
  "BIGBUY_API_TOKEN",
] as const

const CAPS: Record<OrderCapability, boolean> = {
  create_order: true,
  get_order: true,
  // No lookup by our reference is documented (UNVERIFIED): stay false so the
  // caller treats timeouts as maybe_sent and never auto-resends.
  find_by_idempotency_key: false,
  cancel_order: false,
  get_fulfilments: true,
  get_tracking: true,
  request_return: false,
  get_refund_info: false,
}

const STATUS: Record<string, SupplierOrderSnapshot["status"]> = {
  CREATED: "accepted",
  PENDING: "processing",
  PROCESSING: "processing",
  SHIPPED: "shipped",
  CANCELLED: "cancelled",
  REJECTED: "rejected",
}
const TRACK: Record<string, SupplierTracking["status"]> = {
  PENDING: "pending",
  IN_TRANSIT: "in_transit",
  OUT_FOR_DELIVERY: "out_for_delivery",
  DELIVERED: "delivered",
  EXCEPTION: "exception",
  LOST: "lost",
  RETURNED: "returned_to_sender",
}

const toMinor = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0)
    throw new SupplierOrderError("invalid_response", "invalid_response", false)
  return Math.round(v * 100)
}
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}

export class BigbuyOrderConnector implements SupplierOrderConnector {
  readonly id = "bigbuy"
  readonly kind = "live" as const
  readonly capabilities: Record<OrderCapability, boolean> = { ...CAPS }
  private readonly base: string

  constructor(private readonly deps: BigbuyDeps) {
    try {
      this.base = checkTarget(
        deps.baseUrl,
        "api",
        deps.env ?? process.env,
        deps.supplierHosts
      ).url.origin
    } catch (e) {
      throw new SupplierOrderError(
        e instanceof ConnectorError ? e.code : "config_invalid",
        "definitely_not_sent",
        false,
        "bigbuy base url rejected"
      )
    }
  }

  private async call(
    method: "GET" | "POST",
    path: string,
    timeout_ms: number,
    body?: unknown
  ): Promise<{ status: number; json: unknown }> {
    let res: BigbuyHttpResponse
    try {
      res = await this.deps.transport({
        method,
        url: `${this.base}${path}`,
        headers: {
          authorization: `Bearer ${this.deps.getToken()}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        timeout_ms,
      })
    } catch {
      // The request may have reached the supplier: never claim "not sent".
      throw new SupplierOrderError(
        "timeout_after_send",
        "maybe_sent",
        false,
        "bigbuy transport failed"
      )
    }
    if (res.status === 401 || res.status === 403)
      throw new SupplierOrderError("auth_failed", "rejected", false)
    if (res.status === 429)
      throw new SupplierOrderError("rate_limited", "maybe_sent", false)
    if (res.status >= 500)
      throw new SupplierOrderError("supplier_unavailable", "maybe_sent", false)
    let json: unknown = null
    if (res.body.length > 0) {
      if (res.body.length > 1_000_000)
        throw new SupplierOrderError(
          "invalid_response",
          "invalid_response",
          false
        )
      try {
        json = JSON.parse(res.body)
      } catch {
        throw new SupplierOrderError(
          "invalid_response",
          "invalid_response",
          false
        )
      }
    }
    return { status: res.status, json }
  }

  async createOrder(
    req: SupplierOrderRequest,
    opts: { idempotency_key: string; timeout_ms: number }
  ): Promise<SupplierOrderAck> {
    const parsed = supplierOrderRequestSchema.safeParse(req)
    if (
      !parsed.success ||
      !/^[A-Za-z0-9._:-]{1,100}$/.test(opts.idempotency_key)
    )
      throw new SupplierOrderError(
        "invalid_request",
        "definitely_not_sent",
        false
      )
    const r = parsed.data
    const dest = await this.deps.resolveDestination(r.order_ref)
    if (!dest || dest.country !== r.destination_country)
      throw new SupplierOrderError(
        "destination_unavailable",
        "definitely_not_sent",
        false
      )
    const { status, json } = await this.call(
      "POST",
      "/rest/order/create.json",
      opts.timeout_ms,
      {
        order: {
          internalReference: opts.idempotency_key,
          language: "en",
          paymentMethod: "moneybox",
          carriers: this.deps.carrierName
            ? [{ name: this.deps.carrierName }]
            : [],
          shippingAddress: {
            firstName: dest.first_name,
            lastName: dest.last_name,
            country: dest.country,
            postcode: dest.postcode,
            town: dest.town,
            address: dest.street,
            phone: dest.phone,
            email: dest.email,
          },
          products: r.lines.map((l) => ({
            reference: l.supplier_variant_ref,
            quantity: l.quantity,
            internalReference: l.line_ref,
          })),
        },
      }
    )
    // Only an explicit 400/422 means the supplier refused the order. 409
    // (duplicate reference), 408, 425 and any other 4xx may mean it holds the
    // order: maybe_sent, never rejected (IR-W2-227 M1).
    if (status === 400 || status === 422)
      throw new SupplierOrderError("supplier_rejected", "rejected", false)
    if (status >= 400)
      throw new SupplierOrderError(
        status === 409 ? "duplicate_reference" : "ambiguous_4xx",
        "maybe_sent",
        false
      )
    const o = rec(json)
    return parseResponse(ackSchema, {
      external_order_ref: String(o.id ?? ""),
      status: "accepted",
      confirmed_cost_minor: toMinor(o.total),
      currency: r.currency,
      accepted_at: o.createdAt,
    })
  }

  async getOrder(ref: {
    external_order_ref?: string
    idempotency_key?: string
  }): Promise<SupplierOrderSnapshot | null> {
    if (!ref.external_order_ref)
      throw capabilityUnsupported("find_by_idempotency_key")
    const id = encodeURIComponent(ref.external_order_ref)
    const { status, json } = await this.call(
      "GET",
      `/rest/order/${id}.json`,
      15000
    )
    if (status === 404) return null
    if (status >= 400)
      throw new SupplierOrderError("supplier_rejected", "rejected", false)
    const o = rec(json)
    return parseResponse(snapshotSchema, {
      external_order_ref: String(o.id ?? ""),
      idempotency_key:
        typeof o.internalReference === "string" ? o.internalReference : null,
      status: STATUS[String(o.status)],
      confirmed_cost_minor: o.total === undefined ? null : toMinor(o.total),
      currency:
        typeof o.currency === "string" ? o.currency.toLowerCase() : "eur",
    })
  }

  async cancelOrder(_ref: {
    external_order_ref: string
  }): Promise<{ outcome: "cancelled" | "refused" | "unknown" }> {
    throw capabilityUnsupported("cancel_order")
  }

  async getFulfilments(ref: {
    external_order_ref: string
  }): Promise<SupplierFulfilment[]> {
    const rows = await this.tracking(ref.external_order_ref)
    return rows
      .filter((t) => typeof t.trackingNumber === "string")
      .map((t) =>
        parseResponse(fulfilmentSchema, {
          external_shipment_ref: String(t.id ?? ""),
          lines: Array.isArray(t.products)
            ? t.products.map((p) => ({
                supplier_variant_ref: String(rec(p).reference ?? ""),
                quantity: rec(p).quantity,
              }))
            : [],
          carrier_code:
            typeof t.carrier === "string"
              ? t.carrier
                  .toLowerCase()
                  .replace(/[^a-z0-9_.-]/g, "_")
                  .slice(0, 64)
              : null,
          tracking_number: t.trackingNumber,
          tracking_url: typeof t.url === "string" ? t.url : null,
          shipped_at: t.shippedAt,
        })
      )
  }

  async getTracking(ref: {
    external_order_ref: string
  }): Promise<SupplierTracking[]> {
    const rows = await this.tracking(ref.external_order_ref)
    return rows.map((t) =>
      parseResponse(trackingSchema, {
        external_shipment_ref: String(t.id ?? ""),
        status: TRACK[String(t.status)],
        observed_at: t.updatedAt,
        raw_code:
          typeof t.status === "string"
            ? t.status
                .toLowerCase()
                .replace(/[^a-z0-9_.-]/g, "_")
                .slice(0, 64)
            : null,
        estimated_delivery:
          typeof t.estimatedDelivery === "string" ? t.estimatedDelivery : null,
      })
    )
  }

  private async tracking(
    order_ref: string
  ): Promise<Record<string, unknown>[]> {
    const id = encodeURIComponent(order_ref)
    const { status, json } = await this.call(
      "GET",
      `/rest/tracking/order/${id}.json`,
      15000
    )
    if (status === 404) return []
    if (status >= 400)
      throw new SupplierOrderError("supplier_rejected", "rejected", false)
    if (!Array.isArray(json))
      throw new SupplierOrderError(
        "invalid_response",
        "invalid_response",
        false
      )
    return json.map(rec)
  }

  async requestReturn(_req: SupplierReturnRequest): Promise<SupplierReturnAck> {
    throw capabilityUnsupported("request_return")
  }

  async getRefundInfo(_ref: {
    external_order_ref: string
  }): Promise<SupplierRefundInfo[]> {
    throw capabilityUnsupported("get_refund_info")
  }
}

/**
 * Builds the connector only when BIGBUY_ENABLED=1 and both other variables
 * are set; otherwise null (disabled). Names only: values are never logged.
 */
export function bigbuyConnectorFromEnv(
  env: Record<string, string | undefined>,
  deps: Pick<BigbuyDeps, "transport" | "resolveDestination" | "carrierName">
): BigbuyOrderConnector | null {
  if (env.BIGBUY_ENABLED !== "1") return null
  const baseUrl = env.BIGBUY_API_BASE_URL
  const token = env.BIGBUY_API_TOKEN
  if (!baseUrl || !token) return null
  try {
    return new BigbuyOrderConnector({
      ...deps,
      baseUrl,
      getToken: () => token,
      env,
      supplierHosts: [new URL(baseUrl).hostname.toLowerCase()],
    })
  } catch {
    return null
  }
}
