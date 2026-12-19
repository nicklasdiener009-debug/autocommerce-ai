import { z } from "@medusajs/framework/zod"
import {
  SECRET_REF,
  SUPPLIER_ID,
  type SupplierConfig,
} from "../../lib/supplier/contract"
import {
  isSupplierSecretRef,
  secretRefPrefix,
} from "../../lib/supplier/connectors/secrets"

/**
 * Strict schemas for supplier registry writes (supplier-pipeline.md section 3).
 * Unknown fields are rejected at every level. Secrets only ever appear as
 * `*_ref` names of `SUPPLIER_*` environment variables; anything else that
 * looks like a credential in a non-secret field is rejected.
 */

/** Printable single-line text without control characters. */
const line = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((s) => !/[\u0000-\u001F\u007F]/.test(s), {
      message: "contains control characters",
    })

const secretRef = z.string().regex(SECRET_REF, {
  message: "must be the name of a SUPPLIER_* environment variable",
})

/** Query parameter names that suggest a credential is embedded in a URL. */
const CREDENTIAL_PARAM =
  /(^|[_-])(key|apikey|api_key|token|secret|password|passwd|pwd|auth|signature|sig|credential)s?($|[_-])/i

/**
 * An https URL without credentials, fragment or credential-like query
 * parameters. Host allow-listing and IP checks happen at request time in the
 * safe HTTP client (section 5.1); this only keeps secrets out of config.
 */
export function urlProblem(value: string): string | null {
  let u: URL
  try {
    u = new URL(value)
  } catch {
    return "must be an absolute URL"
  }
  const testLocal =
    u.protocol === "http:" &&
    u.hostname === "127.0.0.1" &&
    u.port !== "" &&
    process.env.NODE_ENV === "test" &&
    process.env.SUPPLIER_TEST_ALLOW_LOCALHOST === "1"
  if (u.protocol !== "https:" && !testLocal) return "must use https"
  if (u.username || u.password) return "must not contain credentials"
  if (u.hash) return "must not have a fragment"
  for (const name of u.searchParams.keys()) {
    if (CREDENTIAL_PARAM.test(name)) {
      return "must not carry credentials in the query (use auth with a secret_ref)"
    }
  }
  return null
}

const httpsUrl = z
  .string()
  .max(2048)
  .superRefine((v, ctx) => {
    const problem = urlProblem(v)
    if (problem) ctx.addIssue({ code: "custom", message: problem })
  })

/** A relative path inside SUPPLIER_FEED_DIR (re-checked at read time). */
export const FEED_PATH =
  /^(?!.*(^|\/)\.\.?(\/|$))[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/

const feedSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("upload") }),
  z.strictObject({
    kind: z.literal("file"),
    path: z.string().max(255).regex(FEED_PATH, {
      message: "must be a relative path without '..' segments",
    }),
  }),
  z.strictObject({ kind: z.literal("https"), url: httpsUrl }),
])

/** Header names that must never be set from supplier config. */
const FORBIDDEN_HEADERS = new Set([
  "host",
  "cookie",
  "content-length",
  "transfer-encoding",
  "connection",
  "proxy-authorization",
  "accept-encoding",
])

const authSchema = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("none") }),
  z.strictObject({
    method: z.literal("api_key_header"),
    header: z
      .string()
      .regex(/^[A-Za-z0-9-]{1,64}$/, { message: "invalid header name" })
      .refine((h) => !FORBIDDEN_HEADERS.has(h.toLowerCase()), {
        message: "header is not allowed",
      }),
    secret_ref: secretRef,
  }),
  z.strictObject({ method: z.literal("bearer"), secret_ref: secretRef }),
  z.strictObject({
    method: z.literal("basic"),
    username_ref: secretRef,
    secret_ref: secretRef,
  }),
])

/**
 * Where a customer sends goods back for this supplier (B169-09). Optional:
 * a return still authorises without it (an ops exception asks an admin to
 * fill it in). Plain text only; shown to the customer in the approval mail.
 */
export const returnInfoSchema = z.strictObject({
  name: line(1, 120),
  address_line1: line(1, 200),
  address_line2: line(1, 200).optional(),
  postal_code: line(1, 20),
  city: line(1, 100),
  country_code: z.string().regex(/^[A-Z]{2}$/),
  /** Short customer-facing note, for example how to label the parcel. */
  note: line(1, 300).optional(),
  /** Supplier contact for return questions: an e-mail address or a phone number (B174-07). */
  contact: line(3, 120)
    .refine((s) => EMAIL_OR_PHONE.test(s), {
      message: "must be an e-mail address or a phone number",
    })
    .optional(),
  /**
   * RMA reference the customer writes on the parcel (B174-07). Letters,
   * digits, space, - _ / # and the placeholders {order} (order display
   * number) and {return} (return number); at least one placeholder.
   */
  rma_reference_pattern: line(3, 60)
    .refine((s) => RMA_PATTERN.test(s) && /\{(order|return)\}/.test(s), {
      message: "use letters, digits and the placeholders {order} or {return}",
    })
    .optional(),
})

const EMAIL_OR_PHONE = /^(?:[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+|\+?[0-9][0-9 ()./-]{5,})$/
const RMA_PATTERN = /^(?:[A-Za-z0-9 _/#-]|\{(?:order|return)\})+$/

const capabilitiesSchema = z.strictObject({
  products: z.boolean(),
  product_updates: z.boolean(),
  stock: z.boolean(),
  stock_full_snapshot: z.boolean(),
  prices: z.boolean(),
  prices_full_snapshot: z.boolean(),
  content: z.boolean(),
  images: z.boolean(),
  metadata: z.boolean(),
})

/** A field path (dot notation, optional `$.` prefix) or a CSV column name. */
const fieldPath = line(1, 200).refine(
  (p) =>
    !p
      .replace(/^\$\./, "")
      .split(".")
      .some(
        (s) => s === "__proto__" || s === "constructor" || s === "prototype"
      ),
  { message: "path segment is not allowed" }
)

/**
 * Canonical fields a MappingConfig may map (the generic RecordMapper reads
 * exactly these). `@`-keys are feed structure, the rest canonical fields.
 */
export const MAPPING_FIELD = new RegExp(
  "^(" +
    [
      "@items",
      "@stock_items",
      "@price_items",
      "@generated_at",
      "@variants",
      "@list_separator",
      "external_product_id",
      "brand",
      "manufacturer",
      "category_ref",
      "(title|subtitle|description)(\\.(de-DE|nl-NL))?",
      "images",
      "attributes",
      "attr\\.[\\p{L}\\p{N} _-]{1,40}",
      "source_updated_at",
      "source_sequence",
      "weight_g",
      "lead_time_days",
      "origin_country",
      "external_variant_id",
      "sku",
      "gtin",
      "mpn",
      "variant_title(\\.(de-DE|nl-NL))?",
      "option\\.[^.\\u0000-\\u001F]{1,40}",
      "cost",
      "cost_currency",
      "rrp",
      "rrp_currency",
      "stock_state",
      "quantity",
    ].join("|") +
    ")$",
  "u"
)

const stockStateSchema = z.enum([
  "in_stock",
  "out_of_stock",
  "backordered",
  "preorder",
  "discontinued",
  "unknown",
])

const paginationSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("none") }),
  z.strictObject({
    type: z.literal("page"),
    param: line(1, 40),
    size_param: line(1, 40).optional(),
    size: z.int().min(1).max(1000).optional(),
  }),
  z.strictObject({
    type: z.literal("offset"),
    param: line(1, 40),
    size_param: line(1, 40),
    size: z.int().min(1).max(1000),
  }),
  z.strictObject({
    type: z.literal("cursor"),
    param: line(1, 40),
    cursor_path: fieldPath,
  }),
  z.strictObject({ type: z.literal("link"), next_path: fieldPath }),
])

/** An absolute path on the API host: no scheme, no `..`, no `//`. */
const apiPath = z
  .string()
  .max(500)
  .regex(/^\/(?!\/)[A-Za-z0-9._~\/-]*$/, {
    message: "must be a path like /v1/products",
  })
  .refine((p) => !p.split("/").some((s) => s === ".." || s === "."), {
    message: "must not contain dot segments",
  })

const restSchema = z.strictObject({
  base_url: httpsUrl,
  products_path: apiPath.optional(),
  updates_path: apiPath.optional(),
  stock_path: apiPath.optional(),
  prices_path: apiPath.optional(),
  items_path: fieldPath,
  pagination: paginationSchema,
  updated_since_param: line(1, 40).optional(),
  timeout_ms: z.int().min(1000).max(120_000).optional(),
  max_pages: z.int().min(1).max(1000).optional(),
  max_items: z.int().min(1).max(50_000).optional(),
})

const mappingSchema = z.strictObject({
  fields: z
    .record(
      z.string().regex(MAPPING_FIELD, { message: "unknown mapping field" }),
      fieldPath
    )
    .refine((f) => Object.keys(f).length <= 100, {
      message: "too many fields",
    }),
  content_locale: z.enum(["de-DE", "nl-NL"]).optional(),
  decimal_separator: z.enum([".", ","]),
  thousands_separator: z.enum(["", ".", ",", " "]).optional(),
  cost_includes_vat: z.boolean(),
  stock_states: z
    .record(line(1, 60), stockStateSchema)
    .refine((m) => Object.keys(m).length <= 100, {
      message: "too many entries",
    })
    .optional(),
  attribute_keys: z
    .record(line(1, 60), z.string().regex(/^([a-z]+|spec:[a-z0-9-]{1,40})$/))
    .refine((m) => Object.keys(m).length <= 200, {
      message: "too many entries",
    })
    .optional(),
  ordering: z.enum([
    "source_sequence",
    "source_timestamp",
    "feed_timestamp",
    "arrival",
  ]),
  empty_feed_valid: z.boolean().optional(),
  stock_max_age_minutes: z.int().min(1).max(525_600).optional(),
  cost_max_age_minutes: z.int().min(1).max(525_600).optional(),
  price_alert_threshold_bp: z.int().min(1).max(100_000).optional(),
  stock_mass_zero_threshold_bp: z.int().min(1).max(10_000).optional(),
  stock_mass_zero_min_skus: z.int().min(1).max(1_000_000).optional(),
  quarantine_fail_ratio: z.number().min(0).max(1).optional(),
  rest: restSchema.optional(),
})

const rateLimitSchema = z.strictObject({
  requests_per_minute: z.int().min(1).max(600),
  max_concurrent: z.int().min(1).max(4),
})

const everySchema = z.strictObject({
  every_minutes: z.int().min(15).max(10_080),
})
const scheduleSchema = z.strictObject({
  catalogue: everySchema.optional(),
  stock: everySchema.optional(),
  cost: everySchema.optional(),
})

const isoTime = z.iso.datetime({ offset: true })
const perDomainTime = z.strictObject({
  catalogue: isoTime.optional(),
  stock: isoTime.optional(),
  cost: isoTime.optional(),
})

const upperList = (re: RegExp, max: number) =>
  z
    .array(z.string().regex(re))
    .max(max)
    .refine((a) => new Set(a).size === a.length, {
      message: "duplicate entries",
    })

/** Fields an operator may set on create (status, health and sync times are not). */
const configurable = {
  name: line(1, 120),
  integration_type: z.enum(["csv_feed", "json_feed", "rest_api"]),
  external_account_ref: line(1, 120).nullable().optional(),
  feed: feedSchema,
  auth: authSchema,
  markets: upperList(/^[A-Z]{2}$/, 50),
  currencies: upperList(/^[A-Z]{3}$/, 20),
  categories: upperList(/^[a-z0-9]+(-[a-z0-9]+)*$/, 200),
  capabilities: capabilitiesSchema,
  mapping: mappingSchema,
  rate_limit: rateLimitSchema,
  schedule: scheduleSchema,
  return_info: returnInfoSchema.nullable().optional(),
}

export const createSupplierSchema = z.strictObject({
  id: z
    .string()
    .regex(SUPPLIER_ID, { message: "invalid supplier id" })
    // Keeps secret prefixes SUPPLIER_<ID>__ unambiguous (contract v1.2, AG8-32).
    .refine((id) => !id.includes("--") && !id.endsWith("-"), {
      message: "supplier id must not contain '--' or end with '-'",
    }),
  ...configurable,
  markets: configurable.markets.default([]),
  currencies: configurable.currencies.default([]),
  categories: configurable.categories.default([]),
  schedule: configurable.schedule.default({}),
})

/** Every configurable field optional; `id`, status, health and sync times are not editable here. */
export const updateSupplierSchema = z
  .strictObject({
    name: configurable.name.optional(),
    integration_type: configurable.integration_type.optional(),
    external_account_ref: configurable.external_account_ref,
    feed: configurable.feed.optional(),
    auth: configurable.auth.optional(),
    markets: configurable.markets.optional(),
    currencies: configurable.currencies.optional(),
    categories: configurable.categories.optional(),
    capabilities: configurable.capabilities.optional(),
    mapping: configurable.mapping.optional(),
    rate_limit: configurable.rate_limit.optional(),
    schedule: configurable.schedule.optional(),
    return_info: configurable.return_info,
  })
  .refine((p) => Object.keys(p).length > 0, { message: "no fields to update" })

export const syncAttemptSchema = z.strictObject({
  attempted_at: isoTime,
  succeeded: z.boolean(),
  health: z.enum(["healthy", "degraded", "failing", "unknown"]),
})

export const domainSchema = z.enum(["catalogue", "stock", "cost"])
export const statusSchema = z.enum([
  "configured",
  "active",
  "paused",
  "failing",
  "disabled",
])

/** Full stored record, validated when read back (defence against hand-edited rows). */
export const storedSupplierSchema = z.strictObject({
  id: z.string().regex(SUPPLIER_ID),
  ...configurable,
  external_account_ref: line(1, 120).nullable(),
  return_info: returnInfoSchema.nullable(),
  status: statusSchema,
  health: z.enum(["healthy", "degraded", "failing", "unknown"]),
  last_attempted_sync_at: perDomainTime,
  last_successful_sync_at: perDomainTime,
})

export type CreateSupplierInput = z.input<typeof createSupplierSchema>
export type UpdateSupplierInput = z.input<typeof updateSupplierSchema>

function authRefs(auth: SupplierConfig["auth"]): string[] {
  switch (auth.method) {
    case "none":
      return []
    case "basic":
      return [auth.username_ref, auth.secret_ref]
    default:
      return [auth.secret_ref]
  }
}

/** Cross-field rules a single field schema cannot express. */
export function crossFieldProblems(
  c: Omit<
    SupplierConfig,
    "status" | "health" | "last_attempted_sync_at" | "last_successful_sync_at"
  >
): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = []
  for (const ref of authRefs(c.auth)) {
    if (!isSupplierSecretRef(c.id, ref)) {
      out.push({
        path: "auth",
        message: `secret refs must be named ${secretRefPrefix(c.id)}<NAME>`,
      })
      break
    }
  }
  if (c.integration_type === "rest_api") {
    if (!c.mapping.rest)
      out.push({ path: "mapping.rest", message: "required for rest_api" })
    else if (
      !c.mapping.rest.products_path &&
      !c.mapping.rest.stock_path &&
      !c.mapping.rest.prices_path
    ) {
      out.push({
        path: "mapping.rest",
        message: "needs at least one of products_path, stock_path, prices_path",
      })
    }
    if (c.feed.kind !== "upload") {
      // REST suppliers read from mapping.rest.base_url; a feed file or URL would be ignored.
      out.push({
        path: "feed",
        message:
          "rest_api reads mapping.rest.base_url; set feed to { kind: 'upload' }",
      })
    }
  } else if (c.mapping.rest) {
    out.push({ path: "mapping.rest", message: "only for rest_api" })
  }
  if (c.capabilities.stock_full_snapshot && !c.capabilities.stock) {
    out.push({
      path: "capabilities.stock_full_snapshot",
      message: "requires stock",
    })
  }
  if (c.capabilities.prices_full_snapshot && !c.capabilities.prices) {
    out.push({
      path: "capabilities.prices_full_snapshot",
      message: "requires prices",
    })
  }
  if (c.capabilities.product_updates && c.integration_type !== "rest_api") {
    out.push({
      path: "capabilities.product_updates",
      message: "only rest_api supports product updates",
    })
  }
  if (c.capabilities.metadata) {
    out.push({
      path: "capabilities.metadata",
      message: "no connector implements metadata yet",
    })
  }
  if (
    c.auth.method !== "none" &&
    c.integration_type !== "rest_api" &&
    c.feed.kind !== "https"
  ) {
    out.push({
      path: "auth",
      message: "auth applies only to https feeds and rest_api",
    })
  }
  if (
    c.external_account_ref &&
    /^(sk|pk|rk)_|^[A-Za-z0-9+/=_-]{32,}$/.test(c.external_account_ref)
  ) {
    out.push({
      path: "external_account_ref",
      message: "looks like a credential; store secrets as a secret_ref",
    })
  }
  return out
}
