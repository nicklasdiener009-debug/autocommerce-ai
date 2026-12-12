import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import {
  MAX_IDENTITY_FAILURES,
  MAX_REJECTED_DRAFTS,
} from "../../lib/support/escalate"
import {
  CASE_STATUSES,
  DRAFT_REJECT_REASONS,
  ESCALATION_REASONS,
  KNOWLEDGE_STATUSES,
  MANUAL_ESCALATION_REASONS,
  SUPPORT_CATEGORIES,
  SUPPORT_CHANNELS,
  SUPPORT_LANGUAGES,
  SUPPORT_PRIORITIES,
  SUPPORT_SIGNALS,
  type CaseStatus,
  type Classification,
  type DraftRejectReason,
  type EscalationReason,
  type IdentityState,
  type KnowledgeStatus,
  type KnowledgeView,
  type ManualEscalationReason,
  type MessageDirection,
  type SupportCategory,
  type SupportChannel,
  type SupportLanguage,
  type SupportPriority,
  type SupportSignal,
} from "../../lib/support/types"
import { findProhibited } from "../../lib/support/draft"
import type { ToolCall } from "../../lib/support/tools"
import { SupportError } from "./errors"
import KnowledgeItem from "./models/knowledge-item"
import SupportCase from "./models/support-case"
import SupportCaseEvent from "./models/support-case-event"
import SupportMessage from "./models/support-message"
import { emailHash } from "../../lib/support/sender"

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }

export type SupportActor = { type: "admin" | "system" | "agent"; id: string }

export type CaseRow = {
  id: string
  store_id: string
  market: string | null
  language: SupportLanguage
  channel: SupportChannel
  category: SupportCategory | null
  priority: SupportPriority
  status: CaseStatus
  order_id: string | null
  identity_state: IdentityState
  identity_failures: number
  signals: SupportSignal[]
  confidence: "high" | "low" | null
  classifier_version: string | null
  escalation_reasons: ManualEscalationReason[]
  assigned_to: string | null
  /** Sender e-mail matches the verified order's; null = unknown (5.4). */
  sender_matches_order: boolean | null
  created_at: Date
  updated_at: Date
}

/** A verified identity check; the order e-mail hash feeds the sender check. */
export type VerifiedIdentity = {
  verified: true
  order_id: string
  order_email_hash?: string | null
}

export type MessageRow = {
  id: string
  case_id: string
  store_id: string
  direction: MessageDirection
  body: string
  language: SupportLanguage
  created_by: string
  template_id: string | null
  evidence_refs: string[] | null
  tools_used: ToolCall[] | null
  approved_by: string | null
  approved_at: Date | null
  rejected_by: string | null
  rejected_at: Date | null
  reject_reason: DraftRejectReason | null
  created_at: Date
}

export type CaseEventRow = {
  id: string
  case_id: string
  type: string
  actor_type: SupportActor["type"]
  actor_id: string
  data: Record<string, unknown> | null
  created_at: Date
}

export type KnowledgeRow = KnowledgeView & {
  source: string
  owner: string
  approved_by: string | null
  approved_at: Date | null
  retired_by: string | null
  retired_at: Date | null
  created_at: Date
}

export type DraftContext = {
  case: CaseRow
  rejected_drafts: number
  template_ids: string[]
}

export const MAX_BODY_CHARS = 10_000

// ----- validation -------------------------------------------------------------

const ID = /^[A-Za-z0-9_-]{1,128}$/
const KEY = /^[a-z][a-z0-9_]{1,63}$/
const MARKET = /^[a-z]{2}$/

const bad = (field: string, why = "is invalid") =>
  new SupportError("invalid_request", 400, `${field} ${why}`)

function requireId(v: unknown, field: string): string {
  if (typeof v !== "string" || !ID.test(v)) throw bad(field)
  return v
}
function requireOneOf<T extends string>(
  v: unknown,
  list: readonly T[],
  field: string
): T {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v))
    throw bad(field)
  return v as T
}
function requireText(v: unknown, field: string, max: number): string {
  if (typeof v !== "string" || v.trim() === "" || v.length > max)
    throw bad(field)
  return v
}
function optionalMarket(v: unknown): string | null {
  if (v === null || v === undefined) return null
  if (typeof v !== "string" || !MARKET.test(v)) throw bad("market")
  return v
}
function requireActor(a: SupportActor): SupportActor {
  if (!a || !["admin", "system", "agent"].includes(a.type)) throw bad("actor")
  return { type: a.type, id: requireText(a.id, "actor.id", 200) }
}
function requireDate(v: unknown, field: string): Date {
  const d = v instanceof Date ? v : typeof v === "string" ? new Date(v) : null
  if (!d || Number.isNaN(d.getTime())) throw bad(field)
  return d
}

/** What a redacted inbound message body says (privacy deletion). */
export const REDACTED_BODY = "[redacted]"
/** Most message ids one redaction call takes. */
export const MAX_REDACT_IDS = 500

const caseNotFound = () =>
  new SupportError("case_not_found", 404, "support case not found")
const messageNotFound = () =>
  new SupportError("message_not_found", 404, "message not found")
const knowledgeNotFound = () =>
  new SupportError("knowledge_not_found", 404, "knowledge item not found")
const forbiddenWrite = () =>
  new SupportError(
    "write_forbidden",
    403,
    "support rows are written only through the support service"
  )

// ----- row mapping -------------------------------------------------------------

const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v)
const date = (v: unknown) => (v ? new Date(v as string) : null)

const toCase = (r: Record<string, any>): CaseRow => ({
  id: r.id,
  store_id: r.store_id,
  market: r.market ?? null,
  language: r.language,
  channel: r.channel,
  category: r.category ?? null,
  priority: r.priority,
  status: r.status,
  order_id: r.order_id ?? null,
  identity_state: r.identity_state,
  identity_failures: Number(r.identity_failures),
  signals: json(r.signals) ?? [],
  confidence: r.confidence ?? null,
  classifier_version: r.classifier_version ?? null,
  escalation_reasons: json(r.escalation_reasons) ?? [],
  assigned_to: r.assigned_to ?? null,
  sender_matches_order:
    r.sender_matches_order === null || r.sender_matches_order === undefined
      ? null
      : Boolean(r.sender_matches_order),
  created_at: new Date(r.created_at),
  updated_at: new Date(r.updated_at),
})
const toMessage = (r: Record<string, any>): MessageRow => ({
  id: r.id,
  case_id: r.case_id,
  store_id: r.store_id,
  direction: r.direction,
  body: r.body,
  language: r.language,
  created_by: r.created_by,
  template_id: r.template_id ?? null,
  evidence_refs: json(r.evidence_refs) ?? null,
  tools_used: json(r.tools_used) ?? null,
  approved_by: r.approved_by ?? null,
  approved_at: date(r.approved_at),
  rejected_by: r.rejected_by ?? null,
  rejected_at: date(r.rejected_at),
  reject_reason: r.reject_reason ?? null,
  created_at: new Date(r.created_at),
})
const toEvent = (r: Record<string, any>): CaseEventRow => ({
  id: r.id,
  case_id: r.case_id,
  type: r.type,
  actor_type: r.actor_type,
  actor_id: r.actor_id,
  data: json(r.data) ?? null,
  created_at: new Date(r.created_at),
})
const toKnowledge = (r: Record<string, any>): KnowledgeRow => ({
  id: r.id,
  key: r.key,
  store_id: r.store_id ?? null,
  market: r.market ?? null,
  language: r.language,
  version: Number(r.version),
  status: r.status,
  body: r.body,
  source: r.source,
  owner: r.owner,
  effective_from: new Date(r.effective_from),
  review_by: date(r.review_by),
  approved_by: r.approved_by ?? null,
  approved_at: date(r.approved_at),
  retired_by: r.retired_by ?? null,
  retired_at: date(r.retired_at),
  created_at: new Date(r.created_at),
})

/** Replaces a generated writer: always throws `write_forbidden`. */
const refuse = async (..._a: unknown[]): Promise<never> => {
  throw forbiddenWrite()
}

/** Replaces a generated reader, which would ignore the store scope. */
const refuseRead = async (..._a: unknown[]): Promise<never> => {
  throw new SupportError(
    "unscoped_read_forbidden",
    403,
    "support rows are read only through the store-scoped service methods"
  )
}

/** Knowledge text that a draft could never use is refused at the door (M3). */
function checkKnowledgeBody(body: string) {
  const codes = findProhibited(body)
  if (codes.length)
    throw new SupportError(
      "knowledge_prohibited",
      409,
      `knowledge text has prohibited content: ${codes.join(", ")}`
    )
}

const TERMINAL: readonly CaseStatus[] = ["closed"]

/** Case event types of a reply send (AG-010-36). */
export const REPLY_STARTED = "reply_send_started"
export const REPLY_SENT = "reply_sent"
export const REPLY_FAILED = "reply_send_failed"
export const REPLY_UNCERTAIN = "reply_send_uncertain"

/**
 * Support storage (commerce-operations.md 5.1-5.3). Pure rules live in
 * src/lib/support; this module stores cases, messages, the append-only case
 * history and versioned knowledge. It does not check who is calling: routes
 * require an admin user for decisions (draft approval, knowledge approval)
 * and pass that user as the actor.
 *
 * - Every method takes the store scope first and filters by it in SQL; a
 *   case or item of another store answers 404, exactly like an unknown id.
 * - `order_id` and `identity_state: verified_order_token` are written only
 *   by `recordIdentity` with an order id that the caller verified (5.2).
 * - Case events are insert-only; message bodies never change after insert, except that
 *   redactInbound replaces inbound bodies for privacy deletion.
 * - The generated CRUD writers are disabled (they throw `write_forbidden`),
 *   and so are the generated readers (`unscoped_read_forbidden`), which would
 *   ignore the store scope.
 */
class SupportModuleService extends MedusaService({
  SupportCase,
  SupportMessage,
  SupportCaseEvent,
  KnowledgeItem,
}) {
  // ----- generated writers disabled -----------------------------------------
  createSupportCases = refuse
  updateSupportCases = refuse
  deleteSupportCases = refuse
  softDeleteSupportCases = refuse
  restoreSupportCases = refuse
  createSupportMessages = refuse
  updateSupportMessages = refuse
  deleteSupportMessages = refuse
  softDeleteSupportMessages = refuse
  restoreSupportMessages = refuse
  createSupportCaseEvents = refuse
  updateSupportCaseEvents = refuse
  deleteSupportCaseEvents = refuse
  softDeleteSupportCaseEvents = refuse
  restoreSupportCaseEvents = refuse
  createKnowledgeItems = refuse
  updateKnowledgeItems = refuse
  deleteKnowledgeItems = refuse
  softDeleteKnowledgeItems = refuse
  restoreKnowledgeItems = refuse

  // ----- generated readers disabled (they ignore the store scope) ------------
  listSupportCases = refuseRead
  listAndCountSupportCases = refuseRead
  retrieveSupportCase = refuseRead
  listSupportMessages = refuseRead
  listAndCountSupportMessages = refuseRead
  retrieveSupportMessage = refuseRead
  listSupportCaseEvents = refuseRead
  listAndCountSupportCaseEvents = refuseRead
  retrieveSupportCaseEvent = refuseRead
  listKnowledgeItems = refuseRead
  listAndCountKnowledgeItems = refuseRead
  retrieveKnowledgeItem = refuseRead

  // ----- helpers ----------------------------------------------------------------

  private async lockCase(
    sql: Sql,
    store_id: string,
    case_id: string
  ): Promise<CaseRow> {
    const rows = await sql.execute(
      `select * from "support_case" where "id" = ? and "store_id" = ? and "deleted_at" is null for update`,
      [case_id, store_id]
    )
    if (!rows[0]) throw caseNotFound()
    return toCase(rows[0])
  }

  private async event(
    sql: Sql,
    c: { id: string; store_id: string },
    type: string,
    actor: SupportActor,
    data: Record<string, unknown> | null = null
  ) {
    await sql.execute(
      `insert into "support_case_event" ("id", "case_id", "store_id", "type", "actor_type", "actor_id", "data")
       values (?, ?, ?, ?, ?, ?, ?::jsonb)`,
      [
        generateEntityId(undefined, "sevt"),
        c.id,
        c.store_id,
        type,
        actor.type,
        actor.id,
        data === null ? null : JSON.stringify(data),
      ]
    )
  }

  private async insertMessage(
    sql: Sql,
    c: CaseRow,
    m: {
      direction: MessageDirection
      body: string
      created_by: string
      template_id?: string | null
      evidence_refs?: string[] | null
      tools_used?: ToolCall[] | null
    }
  ): Promise<MessageRow> {
    const rows = await sql.execute(
      `insert into "support_message" ("id", "case_id", "store_id", "direction", "body", "language", "created_by", "template_id", "evidence_refs", "tools_used")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb) returning *`,
      [
        generateEntityId(undefined, "smsg"),
        c.id,
        c.store_id,
        m.direction,
        m.body,
        c.language,
        m.created_by,
        m.template_id ?? null,
        m.evidence_refs ? JSON.stringify(m.evidence_refs) : null,
        m.tools_used ? JSON.stringify(m.tools_used) : null,
      ]
    )
    return toMessage(rows[0])
  }

  /** Adds reasons and sets `escalated` (unless closed); one event when anything changed. */
  private async escalateLocked(
    sql: Sql,
    c: CaseRow,
    reasons: readonly ManualEscalationReason[],
    actor: SupportActor
  ): Promise<CaseRow> {
    if (!reasons.length) return c
    const merged = [...new Set([...c.escalation_reasons, ...reasons])]
    const added = merged.filter((r) => !c.escalation_reasons.includes(r))
    if (!added.length && c.status === "escalated") return c
    const rows = await sql.execute(
      `update "support_case" set "status" = 'escalated', "escalation_reasons" = ?::jsonb, "updated_at" = now()
       where "id" = ? returning *`,
      [JSON.stringify(merged), c.id]
    )
    await this.event(sql, c, "escalated", actor, {
      reasons: added.length ? added : [...reasons],
      from: c.status,
    })
    return toCase(rows[0])
  }

  // ----- cases --------------------------------------------------------------------

  /** Opens a case with its first inbound message (manual admin intake). */
  @InjectManager()
  async createCase(
    store_id: string,
    input: {
      market?: string | null
      language: SupportLanguage
      channel: SupportChannel
      body: string
      /** Hashed at once; the address itself is never stored (5.4). */
      sender_email?: string | null
    },
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    return this.createCase_(store_id, input, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async createCase_(
    store_id: string,
    input: {
      market?: string | null
      language: SupportLanguage
      channel: SupportChannel
      body: string
      sender_email?: string | null
    },
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    requireId(store_id, "store_id")
    const a = requireActor(actor)
    const language = requireOneOf(
      input?.language,
      SUPPORT_LANGUAGES,
      "language"
    )
    const channel = requireOneOf(input?.channel, SUPPORT_CHANNELS, "channel")
    const market = optionalMarket(input?.market)
    const body = requireText(input?.body, "body", MAX_BODY_CHARS)
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = await sql.execute(
      `insert into "support_case" ("id", "store_id", "market", "language", "channel", "sender_email_hash") values (?, ?, ?, ?, ?, ?) returning *`,
      [
        generateEntityId(undefined, "scase"),
        store_id,
        market,
        language,
        channel,
        emailHash(input?.sender_email),
      ]
    )
    const c = toCase(rows[0])
    await this.event(sql, c, "created", a, { channel })
    const m = await this.insertMessage(sql, c, {
      direction: "inbound",
      body,
      created_by: a.id,
    })
    await this.event(sql, c, "message_added", a, {
      message_id: m.id,
      direction: "inbound",
    })
    return c
  }

  /** Adds a customer message to an open case (intake channels, AG-010-02). */
  @InjectManager()
  async addInboundMessage(
    store_id: string,
    case_id: string,
    body: string,
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MessageRow> {
    return this.addMessage_(
      store_id,
      case_id,
      "inbound",
      body,
      actor,
      sharedContext
    )
  }

  /** Adds an internal note; never shown to the customer. */
  @InjectManager()
  async addInternalNote(
    store_id: string,
    case_id: string,
    body: string,
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MessageRow> {
    return this.addMessage_(
      store_id,
      case_id,
      "internal_note",
      body,
      actor,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async addMessage_(
    store_id: string,
    case_id: string,
    direction: "inbound" | "internal_note",
    body: string,
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MessageRow> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    const a = requireActor(actor)
    const text = requireText(body, "body", MAX_BODY_CHARS)
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    if (TERMINAL.includes(c.status))
      throw new SupportError("case_closed", 409, "support case is closed")
    const m = await this.insertMessage(sql, c, {
      direction,
      body: text,
      created_by: a.id,
    })
    await this.event(
      sql,
      c,
      direction === "inbound" ? "message_added" : "note_added",
      a,
      { message_id: m.id, direction }
    )
    if (direction === "inbound") {
      // New customer text: the old classification no longer covers the case;
      // drafting needs a new classification first.
      await sql.execute(
        `update "support_case" set "category" = null, "confidence" = null,
           "status" = case when "status" = 'waiting_customer' then 'open' else "status" end, "updated_at" = now()
         where "id" = ?`,
        [c.id]
      )
      if (c.category)
        await this.event(sql, c, "reclassification_needed", a, {
          previous_category: c.category,
        })
    }
    return m
  }

  /**
   * Privacy deletion (AG-010-02 request (c)): replaces the body of inbound
   * customer messages with REDACTED_BODY. `message_ids` null redacts every
   * inbound message of the case; otherwise each id must be an inbound message
   * of this case (404 `message_not_found` otherwise, nothing changed). Works
   * on closed cases too. Only an admin user or the system may redact; the
   * event records ids and a count, never text. Repeating it is harmless.
   */
  @InjectManager()
  async redactInbound(
    store_id: string,
    case_id: string,
    message_ids: readonly string[] | null,
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ redacted: number; message_ids: string[] }> {
    return this.redactInbound_(
      store_id,
      case_id,
      message_ids,
      actor,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async redactInbound_(
    store_id: string,
    case_id: string,
    message_ids: readonly string[] | null,
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ redacted: number; message_ids: string[] }> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    const a = requireActor(actor)
    if (a.type === "agent")
      throw new SupportError(
        "actor_forbidden",
        403,
        "only an admin user or the system may redact"
      )
    if (message_ids !== null) {
      if (
        !Array.isArray(message_ids) ||
        message_ids.length === 0 ||
        message_ids.length > MAX_REDACT_IDS
      )
        throw bad("message_ids")
      message_ids.forEach((id) => requireId(id, "message_ids"))
    }
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    const wanted = message_ids === null ? null : [...new Set(message_ids)]
    const found: { id: string }[] = await sql.execute(
      `select "id" from "support_message" where "case_id" = ? and "store_id" = ? and "direction" = 'inbound' and "deleted_at" is null` +
        (wanted ? ` and "id" in (?)` : "") +
        ` order by "created_at", "id"`,
      wanted ? [c.id, store_id, wanted] : [c.id, store_id]
    )
    if (wanted && found.length !== wanted.length) throw messageNotFound()
    const ids = found.map((r) => r.id)
    if (ids.length) {
      await sql.execute(
        `update "support_message" set "body" = ?, "updated_at" = now() where "id" in (?)`,
        [REDACTED_BODY, ids]
      )
    }
    await this.event(sql, c, "inbound_redacted", a, {
      message_ids: ids,
      count: ids.length,
    })
    return { redacted: ids.length, message_ids: ids }
  }

  /**
   * Privacy deletion of one requester (SEC-W2-05, IR-W2-50 F1/F3), in one
   * transaction: the given cases (from the requester's intake contacts) plus
   * every case of the store whose `sender_email_hash` matches one of the
   * requester's addresses (admin manual intake). In those cases it replaces
   * with REDACTED_BODY the bodies of inbound messages and of unapproved
   * drafts (pending or rejected, which may quote the customer), soft-deleted
   * rows included, and clears `sender_email_hash`. Staff notes, approved
   * replies, reject reason codes and the case history are kept. Unknown case
   * ids are skipped. Idempotent. Admin user or system only; events record
   * counts, never text.
   */
  @InjectManager()
  async eraseRequester(
    store_id: string,
    input: { case_ids: readonly string[]; emails: readonly string[] },
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ case_ids: string[]; redacted: number }> {
    return this.eraseRequester_(store_id, input, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async eraseRequester_(
    store_id: string,
    input: { case_ids: readonly string[]; emails: readonly string[] },
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ case_ids: string[]; redacted: number }> {
    requireId(store_id, "store_id")
    const a = requireActor(actor)
    if (a.type === "agent")
      throw new SupportError(
        "actor_forbidden",
        403,
        "only an admin user or the system may redact"
      )
    const ids = input?.case_ids
    const emails = input?.emails
    if (
      !Array.isArray(ids) ||
      !Array.isArray(emails) ||
      ids.length > MAX_REDACT_IDS ||
      emails.length > MAX_REDACT_IDS
    )
      throw bad("erasure")
    ids.forEach((id) => requireId(id, "case_ids"))
    const hashes = [
      ...new Set(
        emails.map((e) => emailHash(e)).filter((h): h is string => !!h)
      ),
    ]
    if (!ids.length && !hashes.length) return { case_ids: [], redacted: 0 }
    const sql = sharedContext.transactionManager as unknown as Sql
    const conds: string[] = []
    const params: unknown[] = [store_id]
    if (ids.length) {
      conds.push(`"id" in (?)`)
      params.push([...new Set(ids)])
    }
    if (hashes.length) {
      conds.push(`"sender_email_hash" in (?)`)
      params.push(hashes)
    }
    const cases: {
      id: string
      store_id: string
      sender_email_hash: string | null
    }[] = await sql.execute(
      `select "id", "store_id", "sender_email_hash" from "support_case" where "store_id" = ? and (${conds.join(" or ")}) order by "id" for update`,
      params
    )
    let total = 0
    for (const c of cases) {
      const rows = await sql.execute(
        `update "support_message" set "body" = ?, "updated_at" = now()
         where "case_id" = ? and "store_id" = ? and "body" <> ?
           and ("direction" = 'inbound' or "direction" = 'outbound_draft')
         returning "id"`,
        [REDACTED_BODY, c.id, store_id, REDACTED_BODY]
      )
      const hadHash = c.sender_email_hash !== null
      if (hadHash)
        await sql.execute(
          `update "support_case" set "sender_email_hash" = null, "updated_at" = now() where "id" = ?`,
          [c.id]
        )
      if (rows.length || hadHash)
        await this.event(sql, c, "requester_erased", a, {
          messages_redacted: rows.length,
          sender_hash_cleared: hadHash,
        })
      total += rows.length
    }
    return { case_ids: cases.map((c) => c.id), redacted: total }
  }

  /**
   * Retention sweep (docs/operations/data-retention.md): replaces inbound
   * customer text of resolved or closed cases not touched since `before` with
   * REDACTED_BODY, across stores, in batches of `batch` messages (one
   * transaction and SKIP LOCKED per batch), and records one system event per
   * case and batch. Cases in `exclude_case_ids` (an open privacy request) are
   * kept. `dry` only counts. Idempotent. Counts only.
   */
  async redactExpiredInbound(
    before: Date,
    opts: {
      dry?: boolean
      batch?: number
      max_batches?: number
      exclude_case_ids?: readonly string[]
    } = {}
  ): Promise<{ cases: number; redacted: number }> {
    const batch = Math.min(Math.max(Math.trunc(opts.batch ?? 500), 1), 5000)
    const exclude = [...(opts.exclude_case_ids ?? [])]
    if (opts.dry) return this.countExpiredInbound(before, exclude)
    const cases = new Set<string>()
    let redacted = 0
    for (let i = 0; i < (opts.max_batches ?? 200); i++) {
      const r = await this.redactBatch(before, batch, exclude)
      r.cases.forEach((c) => cases.add(c))
      redacted += r.redacted
      if (r.redacted < batch) break
    }
    return { cases: cases.size, redacted }
  }

  private static dueInbound = (
    exclude: string[]
  ) => `m."case_id" = c."id" and m."store_id" = c."store_id"
    and m."direction" = 'inbound' and m."deleted_at" is null and c."deleted_at" is null
    and m."body" <> ? and c."status" in ('resolved', 'closed') and c."updated_at" < ?${
      exclude.length ? ` and c."id" not in (?)` : ""
    }`

  @InjectManager()
  protected async countExpiredInbound(
    before: Date,
    exclude: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ cases: number; redacted: number }> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select count(*)::int as n, count(distinct c."id")::int as cases from "support_message" m, "support_case" c
       where ${SupportModuleService.dueInbound(exclude)}`,
      [REDACTED_BODY, before, ...(exclude.length ? [exclude] : [])]
    )
    return { cases: Number(rows[0].cases), redacted: Number(rows[0].n) }
  }

  @InjectTransactionManager()
  protected async redactBatch(
    before: Date,
    batch: number,
    exclude: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ cases: string[]; redacted: number }> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows: { id: string; store_id: string; case_id: string }[] =
      await sql.execute(
        `update "support_message" set "body" = ?, "updated_at" = now()
         where "id" in (select m."id" from "support_message" m, "support_case" c
           where ${SupportModuleService.dueInbound(exclude)}
           order by m."created_at", m."id" limit ? for update of m skip locked)
         returning "id", "store_id", "case_id"`,
        [
          REDACTED_BODY,
          REDACTED_BODY,
          before,
          ...(exclude.length ? [exclude] : []),
          batch,
        ]
      )
    const byCase = new Map<string, { store_id: string; ids: string[] }>()
    for (const r of rows) {
      const e = byCase.get(r.case_id) ?? { store_id: r.store_id, ids: [] }
      e.ids.push(r.id)
      byCase.set(r.case_id, e)
    }
    for (const [case_id, e] of byCase) {
      await this.event(
        sql,
        { id: case_id, store_id: e.store_id },
        "inbound_redacted",
        { type: "system", id: "retention" },
        { message_ids: e.ids, count: e.ids.length }
      )
    }
    return { cases: [...byCase.keys()], redacted: rows.length }
  }

  /** A case with its messages and history, oldest first; 404 outside the store. */
  @InjectManager()
  async getCase(
    store_id: string,
    case_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow & { messages: MessageRow[]; events: CaseEventRow[] }> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "support_case" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [case_id, store_id]
    )
    if (!rows[0]) throw caseNotFound()
    const messages = await sql.execute(
      `select * from "support_message" where "case_id" = ? and "store_id" = ? and "deleted_at" is null order by "created_at" asc, "id" asc`,
      [case_id, store_id]
    )
    const events = await sql.execute(
      `select * from "support_case_event" where "case_id" = ? and "store_id" = ? and "deleted_at" is null order by "created_at" asc, "id" asc`,
      [case_id, store_id]
    )
    return {
      ...toCase(rows[0]),
      messages: messages.map(toMessage),
      events: events.map(toEvent),
    }
  }

  /** Cases of the store, newest first. */
  /**
   * Counts of the store's cases created in [from, to): all, and those that
   * were escalated (reasons recorded or status escalated). Two integers, no
   * case rows (owner overview, AG-015-41).
   */
  @InjectManager()
  async countWindow(
    store_id: string,
    from: Date,
    to: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ total: number; escalated: number }> {
    requireId(store_id, "store_id")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select count(*)::int as total,
         (count(*) filter (where "status" = 'escalated'
            or ("escalation_reasons" is not null and "escalation_reasons"::text not in ('[]', 'null'))))::int as escalated
       from "support_case"
       where "store_id" = ? and "deleted_at" is null and "created_at" >= ? and "created_at" < ?`,
      [store_id, from, to]
    )
    return {
      total: Number(rows[0].total),
      escalated: Number(rows[0].escalated),
    }
  }

  @InjectManager()
  async listCases(
    store_id: string,
    filter: {
      status?: CaseStatus
      category?: SupportCategory
      priority?: SupportPriority
    } = {},
    page: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ cases: CaseRow[]; count: number }> {
    requireId(store_id, "store_id")
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [store_id]
    if (filter.status !== undefined) {
      where.push(`"status" = ?`)
      params.push(requireOneOf(filter.status, CASE_STATUSES, "status"))
    }
    if (filter.category !== undefined) {
      where.push(`"category" = ?`)
      params.push(requireOneOf(filter.category, SUPPORT_CATEGORIES, "category"))
    }
    if (filter.priority !== undefined) {
      where.push(`"priority" = ?`)
      params.push(requireOneOf(filter.priority, SUPPORT_PRIORITIES, "priority"))
    }
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? 50), 1), 100)
    const offset = Math.max(Math.trunc(page.offset ?? 0), 0)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "support_case" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "support_case" where ${cond} order by "created_at" desc, "id" desc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { cases: rows.map(toCase), count: Number(count) }
  }

  /**
   * The hand-off queue (AG-010-12): the store's escalated cases, most urgent
   * first, then oldest first, each with its inbound text so the caller can
   * redact it. `awaiting_classification` counts `new` cases that no one has
   * classified yet, so nothing waits unseen.
   */
  @InjectManager()
  async escalatedQueue(
    store_id: string,
    filter: { reason?: EscalationReason } = {},
    page: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{
    cases: (CaseRow & { inbound_text: string })[]
    count: number
    awaiting_classification: number
  }> {
    requireId(store_id, "store_id")
    const where = [
      `"store_id" = ?`,
      `"deleted_at" is null`,
      `"status" = 'escalated'`,
    ]
    const params: unknown[] = [store_id]
    if (filter.reason !== undefined) {
      where.push(`"escalation_reasons" @> ?::jsonb`)
      params.push(
        JSON.stringify([
          requireOneOf(filter.reason, ESCALATION_REASONS, "reason"),
        ])
      )
    }
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? 50), 1), 100)
    const offset = Math.max(Math.trunc(page.offset ?? 0), 0)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "support_case" where ${cond}`,
      params
    )
    const [{ waiting }] = await sql.execute(
      `select count(*)::int as waiting from "support_case" where "store_id" = ? and "deleted_at" is null and "status" = 'new'`,
      [store_id]
    )
    const rows = await sql.execute(
      `select * from "support_case" where ${cond}
       order by case "priority" when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,
         "created_at" asc, "id" asc limit ? offset ?`,
      [...params, limit, offset]
    )
    const ids = rows.map((r: Record<string, any>) => r.id)
    const texts = new Map<string, string[]>()
    if (ids.length) {
      const msgs = await sql.execute(
        `select "case_id", "body" from "support_message"
         where "store_id" = ? and "direction" = 'inbound' and "deleted_at" is null and "case_id" in (${ids.map(() => "?").join(",")})
         order by "created_at" asc, "id" asc`,
        [store_id, ...ids]
      )
      for (const m of msgs)
        texts.set(m.case_id, [...(texts.get(m.case_id) ?? []), m.body])
    }
    return {
      cases: rows.map((r: Record<string, any>) => ({
        ...toCase(r),
        inbound_text: (texts.get(r.id) ?? []).join("\n"),
      })),
      count: Number(count),
      awaiting_classification: Number(waiting),
    }
  }

  /** Concatenated inbound text of a case, for the classifier (never logged). */
  @InjectManager()
  async inboundText(
    store_id: string,
    case_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ case: CaseRow; text: string }> {
    const c = await this.getCase(store_id, case_id, sharedContext)
    const { messages, events: _e, ...row } = c
    return {
      case: row,
      text: messages
        .filter((m) => m.direction === "inbound")
        .map((m) => m.body)
        .join("\n"),
    }
  }

  /**
   * Stores a classification and escalates for the given reasons, in one
   * transaction. A `new` case becomes `open`.
   */
  @InjectManager()
  async recordClassification(
    store_id: string,
    case_id: string,
    result: Classification & { classifier_version: string },
    reasons: readonly EscalationReason[],
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    return this.recordClassification_(
      store_id,
      case_id,
      result,
      reasons,
      actor,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async recordClassification_(
    store_id: string,
    case_id: string,
    result: Classification & { classifier_version: string },
    reasons: readonly EscalationReason[],
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    const a = requireActor(actor)
    const category = requireOneOf(
      result?.category,
      SUPPORT_CATEGORIES,
      "category"
    )
    const priority = requireOneOf(
      result?.urgency,
      SUPPORT_PRIORITIES,
      "urgency"
    )
    const confidence = requireOneOf(
      result?.confidence,
      ["high", "low"] as const,
      "confidence"
    )
    const signals = (
      Array.isArray(result?.signals) ? result.signals : [null]
    ).map((s) => requireOneOf(s, SUPPORT_SIGNALS, "signals"))
    const version = requireText(
      result?.classifier_version,
      "classifier_version",
      64
    )
    const checked = (reasons ?? []).map((r) =>
      requireOneOf(r, ESCALATION_REASONS, "reasons")
    )
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    if (TERMINAL.includes(c.status))
      throw new SupportError("case_closed", 409, "support case is closed")
    const rows = await sql.execute(
      `update "support_case" set "category" = ?, "priority" = ?, "confidence" = ?, "signals" = ?::jsonb, "classifier_version" = ?,
         "status" = case when "status" = 'new' then 'open' else "status" end, "updated_at" = now()
       where "id" = ? returning *`,
      [category, priority, confidence, JSON.stringify(signals), version, c.id]
    )
    await this.event(sql, c, "classified", a, {
      category,
      priority,
      confidence,
      signals,
      classifier_version: version,
    })
    return this.escalateLocked(sql, toCase(rows[0]), checked, a)
  }

  /**
   * Records the outcome of an identity check the caller ran through
   * `order_access` (5.2). Only a verified result sets `order_id`. The
   * MAX_IDENTITY_FAILURES-th failure escalates with `identity_uncertain`.
   */
  @InjectManager()
  async recordIdentity(
    store_id: string,
    case_id: string,
    result: VerifiedIdentity | { verified: false },
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    return this.recordIdentity_(store_id, case_id, result, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordIdentity_(
    store_id: string,
    case_id: string,
    result: VerifiedIdentity | { verified: false },
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    const a = requireActor(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    if (TERMINAL.includes(c.status))
      throw new SupportError("case_closed", 409, "support case is closed")
    // Locked only after repeated failures (IR-W2-27 M3).
    if (c.identity_failures >= MAX_IDENTITY_FAILURES)
      throw new SupportError(
        "identity_locked",
        409,
        "identity checks are locked after repeated failures"
      )
    if (result?.verified === true) {
      const order_id = requireId(result.order_id, "order_id")
      // Sender check (5.4 amendment): compare hashes; unknown stays null.
      const rows = await sql.execute(
        `update "support_case" set "identity_state" = 'verified_order_token', "order_id" = ?,
           "sender_matches_order" = case when "sender_email_hash" is null or ?::text is null then null else "sender_email_hash" = ?::text end,
           "updated_at" = now() where "id" = ? returning *`,
        [
          order_id,
          result.order_email_hash ?? null,
          result.order_email_hash ?? null,
          c.id,
        ]
      )
      if (
        c.identity_state === "verified_order_token" &&
        c.order_id &&
        c.order_id !== order_id
      )
        await this.event(sql, c, "identity_reverified", a, {
          from_order_id: c.order_id,
          order_id,
        })
      else await this.event(sql, c, "identity_verified", a, { order_id })
      const verified = toCase(rows[0])
      // A sender who is not the order's customer goes to a person; order
      // facts stay withheld (identity_uncertain), but the case is not locked
      // (IR-W2-27 M3): a person decides.
      return verified.sender_matches_order === false
        ? this.escalateLocked(sql, verified, ["identity_uncertain"], a)
        : verified
    }
    const rows = await sql.execute(
      `update "support_case" set "identity_failures" = "identity_failures" + 1,
         "identity_state" = case when "identity_state" = 'verified_order_token' then "identity_state" else 'failed' end,
         "updated_at" = now()
       where "id" = ? returning *`,
      [c.id]
    )
    const updated = toCase(rows[0])
    await this.event(sql, c, "identity_failed", a, {
      failures: updated.identity_failures,
    })
    return updated.identity_failures >= MAX_IDENTITY_FAILURES
      ? this.escalateLocked(sql, updated, ["identity_uncertain"], a)
      : updated
  }

  /** Manual or rule escalation with codes from a fixed list. */
  @InjectManager()
  async escalateCase(
    store_id: string,
    case_id: string,
    reasons: readonly ManualEscalationReason[],
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    return this.escalateCase_(store_id, case_id, reasons, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async escalateCase_(
    store_id: string,
    case_id: string,
    reasons: readonly ManualEscalationReason[],
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    const a = requireActor(actor)
    if (!Array.isArray(reasons) || reasons.length === 0) throw bad("reasons")
    const checked = reasons.map((r) =>
      requireOneOf(r, MANUAL_ESCALATION_REASONS, "reasons")
    )
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    if (TERMINAL.includes(c.status))
      throw new SupportError("case_closed", 409, "support case is closed")
    return this.escalateLocked(sql, c, checked, a)
  }

  /**
   * Resolves a case (admin decision). Allowed from open, waiting_customer,
   * waiting_internal and escalated; already resolved answers the same case
   * without a new event (idempotent); new or closed answers 409
   * `invalid_transition`.
   */
  @InjectManager()
  async resolveCase(
    store_id: string,
    case_id: string,
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    return this.finishCase_(store_id, case_id, "resolved", actor, sharedContext)
  }

  /**
   * Closes a case. Allowed from any status except new; already closed answers
   * the same case without a new event (idempotent). Closed is final.
   */
  @InjectManager()
  async closeCase(
    store_id: string,
    case_id: string,
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    return this.finishCase_(store_id, case_id, "closed", actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async finishCase_(
    store_id: string,
    case_id: string,
    to: "resolved" | "closed",
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<CaseRow> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    const a = requireActor(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    if (c.status === to) return c
    const allowed: readonly CaseStatus[] =
      to === "resolved"
        ? ["open", "waiting_customer", "waiting_internal", "escalated"]
        : [
            "open",
            "waiting_customer",
            "waiting_internal",
            "escalated",
            "resolved",
          ]
    if (!allowed.includes(c.status))
      throw new SupportError(
        "invalid_transition",
        409,
        `support case cannot go from ${c.status} to ${to}`
      )
    const rows = await sql.execute(
      `update "support_case" set "status" = ?, "updated_at" = now() where "id" = ? returning *`,
      [to, c.id]
    )
    await this.event(sql, c, to, a, { from: c.status })
    return toCase(rows[0])
  }

  /**
   * Intake safety net: escalates (`manual_review`) cases still in `new` after
   * `olderThanMs`, across stores, at most `limit` per call. Returns how many
   * were escalated. One failing case does not stop the others.
   */
  @InjectManager()
  async escalateStaleNewCases(
    olderThanMs: number,
    limit: number,
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.manager as unknown as Sql
    const rows: { id: string; store_id: string }[] = await sql.execute(
      `select "id", "store_id" from "support_case" where "status" = 'new' and "deleted_at" is null
         and "created_at" < ? order by "created_at" limit ?`,
      [new Date(Date.now() - olderThanMs), Math.min(Math.max(limit, 1), 500)]
    )
    let n = 0
    for (const r of rows) {
      try {
        await this.escalateCase(r.store_id, r.id, ["manual_review"], actor)
        n++
      } catch {
        // left in `new`; the next sweep tries again
      }
    }
    return n
  }

  // ----- drafts -----------------------------------------------------------------

  /** What the draft route needs: the case, rejected drafts, templates used. */
  @InjectManager()
  async draftContext(
    store_id: string,
    case_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<DraftContext> {
    const c = await this.getCase(store_id, case_id, sharedContext)
    const { messages, events: _e, ...row } = c
    const drafts = messages.filter(
      (m) =>
        m.direction === "outbound_draft" || m.direction === "outbound_approved"
    )
    return {
      case: row,
      rejected_drafts: drafts.filter((m) => m.rejected_at).length,
      template_ids: drafts
        .map((m) => m.template_id)
        .filter((t): t is string => !!t),
    }
  }

  /**
   * Stores a composed draft (`outbound_draft`) and escalates for the given
   * reasons in one transaction. The caller has already refused drafts with
   * prohibited content (lib/support/draft.ts).
   */
  @InjectManager()
  async addDraft(
    store_id: string,
    case_id: string,
    draft: {
      body: string
      template_id: string
      evidence_refs: string[]
      tools_used: ToolCall[]
    },
    reasons: readonly EscalationReason[],
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ message: MessageRow; case: CaseRow }> {
    return this.addDraft_(
      store_id,
      case_id,
      draft,
      reasons,
      actor,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async addDraft_(
    store_id: string,
    case_id: string,
    draft: {
      body: string
      template_id: string
      evidence_refs: string[]
      tools_used: ToolCall[]
    },
    reasons: readonly EscalationReason[],
    actor: SupportActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ message: MessageRow; case: CaseRow }> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    const a = requireActor(actor)
    // A draft holds a knowledge body (max MAX_BODY_CHARS) plus fixed template text.
    const body = requireText(draft?.body, "body", MAX_BODY_CHARS * 2)
    const template_id = requireText(draft?.template_id, "template_id", 128)
    if (!Array.isArray(draft.evidence_refs) || !Array.isArray(draft.tools_used))
      throw bad("draft")
    const checked = (reasons ?? []).map((r) =>
      requireOneOf(r, ESCALATION_REASONS, "reasons")
    )
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    if (TERMINAL.includes(c.status))
      throw new SupportError("case_closed", 409, "support case is closed")
    const message = await this.insertMessage(sql, c, {
      direction: "outbound_draft",
      body,
      created_by: a.id,
      template_id,
      evidence_refs: draft.evidence_refs,
      tools_used: draft.tools_used,
    })
    await this.event(sql, c, "draft_created", a, {
      message_id: message.id,
      template_id,
      evidence_refs: draft.evidence_refs,
    })
    return { message, case: await this.escalateLocked(sql, c, checked, a) }
  }

  /**
   * Marks a draft `outbound_approved` (route: admin user only). One
   * conditional update: a rejected, approved or unknown draft is refused.
   * Nothing is sent: `customer_message.send` is level 0 and not built.
   */
  @InjectManager()
  async approveDraft(
    store_id: string,
    case_id: string,
    message_id: string,
    user_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MessageRow> {
    return this.approveDraft_(
      store_id,
      case_id,
      message_id,
      user_id,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async approveDraft_(
    store_id: string,
    case_id: string,
    message_id: string,
    user_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<MessageRow> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    requireId(message_id, "message_id")
    const user = requireId(user_id, "user_id")
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    if (TERMINAL.includes(c.status))
      throw new SupportError("case_closed", 409, "support case is closed")
    await this.checkEvidence(sql, c, message_id)
    // Four eyes (IR-W2-79 L1): the author of a draft cannot approve it.
    const own = await sql.execute(
      `select 1 from "support_message" where "id" = ? and "case_id" = ? and "store_id" = ? and "direction" = 'outbound_draft' and "created_by" = ? and "deleted_at" is null`,
      [message_id, c.id, store_id, user]
    )
    if (own[0])
      throw new SupportError(
        "self_approval",
        403,
        "a draft cannot be approved by its author"
      )
    const rows = await sql.execute(
      `update "support_message" set "direction" = 'outbound_approved', "approved_by" = ?, "approved_at" = now(), "updated_at" = now()
       where "id" = ? and "case_id" = ? and "store_id" = ? and "direction" = 'outbound_draft' and "rejected_at" is null and "deleted_at" is null
       returning *`,
      [user, message_id, c.id, store_id]
    )
    if (!rows[0]) throw await this.draftStateError(sql, c, message_id)
    await this.event(
      sql,
      c,
      "draft_approved",
      { type: "admin", id: user },
      { message_id }
    )
    return toMessage(rows[0])
  }

  /** Rejects a draft (admin user) with a fixed reason; the second rejection escalates. */
  @InjectManager()
  async rejectDraft(
    store_id: string,
    case_id: string,
    message_id: string,
    reason: DraftRejectReason,
    user_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ message: MessageRow; case: CaseRow }> {
    return this.rejectDraft_(
      store_id,
      case_id,
      message_id,
      reason,
      user_id,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async rejectDraft_(
    store_id: string,
    case_id: string,
    message_id: string,
    reason: DraftRejectReason,
    user_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ message: MessageRow; case: CaseRow }> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    requireId(message_id, "message_id")
    const user = requireId(user_id, "user_id")
    const code = requireOneOf(reason, DRAFT_REJECT_REASONS, "reason")
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    if (TERMINAL.includes(c.status))
      throw new SupportError("case_closed", 409, "support case is closed")
    const rows = await sql.execute(
      `update "support_message" set "rejected_by" = ?, "rejected_at" = now(), "reject_reason" = ?, "updated_at" = now()
       where "id" = ? and "case_id" = ? and "store_id" = ? and "direction" = 'outbound_draft' and "rejected_at" is null and "deleted_at" is null
       returning *`,
      [user, code, message_id, c.id, store_id]
    )
    if (!rows[0]) throw await this.draftStateError(sql, c, message_id)
    const actor: SupportActor = { type: "admin", id: user }
    await this.event(sql, c, "draft_rejected", actor, {
      message_id,
      reason: code,
    })
    const [{ n }] = await sql.execute(
      `select count(*)::int as n from "support_message" where "case_id" = ? and "rejected_at" is not null and "deleted_at" is null`,
      [c.id]
    )
    const updated =
      Number(n) >= MAX_REJECTED_DRAFTS && !TERMINAL.includes(c.status)
        ? await this.escalateLocked(sql, c, ["repeated_failure"], actor)
        : c
    return { message: toMessage(rows[0]), case: updated }
  }

  /**
   * A draft is approved only while its evidence still holds: every knowledge
   * item it cites is still approved, effective and unexpired, and every order
   * fact is of the order the case is still verified for and the identity is
   * not locked (L8, SEC-0915-06).
   */
  private async checkEvidence(sql: Sql, c: CaseRow, message_id: string) {
    const found = await sql.execute(
      `select "evidence_refs" from "support_message" where "id" = ? and "case_id" = ? and "store_id" = ? and "direction" = 'outbound_draft' and "rejected_at" is null and "deleted_at" is null`,
      [message_id, c.id, c.store_id]
    )
    if (!found[0]) return // the conditional update reports not found or decided
    const refs: string[] = json(found[0].evidence_refs) ?? []
    const ids = refs
      .map((r) => /^knowledge:([A-Za-z0-9_-]+):v\d+$/.exec(r)?.[1])
      .filter((x): x is string => !!x)
    const orders = refs
      .map((r) => /^order:([A-Za-z0-9_-]+):/.exec(r)?.[1])
      .filter((x): x is string => !!x)
    const stale = () =>
      new SupportError(
        "evidence_stale",
        409,
        "the draft's evidence changed; generate a new draft"
      )
    if (
      orders.some(
        (o) =>
          c.identity_state !== "verified_order_token" ||
          c.order_id !== o ||
          // the identity is locked: no order fact holds (SEC-0915-06)
          c.escalation_reasons.includes("identity_uncertain")
      )
    )
      throw stale()
    if (!ids.length) return
    const [{ n }] = await sql.execute(
      `select count(*)::int as n from "knowledge_item" where "id" in (?) and "status" = 'approved' and "deleted_at" is null
         and "effective_from" <= now() and ("review_by" is null or "review_by" > now())
         and ("store_id" = ? or "store_id" is null)`,
      [ids, c.store_id]
    )
    if (Number(n) !== new Set(ids).size) throw stale()
  }

  // ----- reply sending (AG-010-36) -------------------------------------------

  /**
   * Claims the one send of an approved reply. Under the case lock: the case
   * is not closed, the message is `outbound_approved` in this case and store,
   * and no earlier attempt is open or sent. A sent reply answers `sent`
   * (idempotent replay, nothing new recorded); a started or uncertain one is
   * 409 `send_outcome_unknown` (never re-sent automatically); a failed one
   * may be tried again. `attempt` is the attempt number the caller
   * authorised (1 + earlier started attempts); another number means a
   * concurrent send got there first (409 `send_conflict`). Appends
   * `reply_send_started` (codes and ids only).
   */
  @InjectManager()
  async beginReplySend(
    store_id: string,
    case_id: string,
    message_id: string,
    attempt: number,
    actor: SupportActor,
    data: Record<string, string>,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ state: "claimed" | "sent"; message: MessageRow }> {
    return this.beginReplySend_(
      store_id,
      case_id,
      message_id,
      attempt,
      actor,
      data,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async beginReplySend_(
    store_id: string,
    case_id: string,
    message_id: string,
    attempt: number,
    actor: SupportActor,
    data: Record<string, string>,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ state: "claimed" | "sent"; message: MessageRow }> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    requireId(message_id, "message_id")
    const a = requireActor(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const c = await this.lockCase(sql, store_id, case_id)
    if (TERMINAL.includes(c.status))
      throw new SupportError("case_closed", 409, "support case is closed")
    const rows = await sql.execute(
      `select * from "support_message" where "id" = ? and "case_id" = ? and "store_id" = ? and "deleted_at" is null`,
      [message_id, c.id, store_id]
    )
    if (!rows[0]) throw messageNotFound()
    const message = toMessage(rows[0])
    if (message.direction !== "outbound_approved")
      throw new SupportError(
        "reply_not_approved",
        409,
        "only an approved reply can be sent"
      )
    const { last, started } = await this.replySendState(sql, c, message_id)
    if (last === REPLY_SENT) return { state: "sent", message }
    if (last === REPLY_STARTED || last === REPLY_UNCERTAIN)
      throw new SupportError(
        "send_outcome_unknown",
        409,
        "an earlier send of this reply has no confirmed outcome; check the mail log before anything else"
      )
    if (!Number.isInteger(attempt) || attempt !== started + 1)
      throw new SupportError(
        "send_conflict",
        409,
        "another send of this reply started first"
      )
    await this.event(sql, c, REPLY_STARTED, a, {
      ...data,
      message_id,
      attempt: String(attempt),
    })
    return { state: "claimed", message }
  }

  /** Records the outcome of a claimed send (append-only; codes and ids only). */
  @InjectManager()
  async finishReplySend(
    store_id: string,
    case_id: string,
    message_id: string,
    outcome: "sent" | "failed" | "uncertain",
    actor: SupportActor,
    data: Record<string, string>,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    return this.finishReplySend_(
      store_id,
      case_id,
      message_id,
      outcome,
      actor,
      data,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async finishReplySend_(
    store_id: string,
    case_id: string,
    message_id: string,
    outcome: "sent" | "failed" | "uncertain",
    actor: SupportActor,
    data: Record<string, string>,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    requireId(store_id, "store_id")
    requireId(case_id, "case_id")
    requireId(message_id, "message_id")
    const a = requireActor(actor)
    const type = {
      sent: REPLY_SENT,
      failed: REPLY_FAILED,
      uncertain: REPLY_UNCERTAIN,
    }[outcome]
    if (!type) throw bad("outcome")
    const sql = sharedContext.transactionManager as unknown as Sql
    // Not lockCase: the outcome is recorded even if the case closed meanwhile.
    const rows = await sql.execute(
      `select * from "support_case" where "id" = ? and "store_id" = ? and "deleted_at" is null for update`,
      [case_id, store_id]
    )
    if (!rows[0]) throw caseNotFound()
    const c = toCase(rows[0])
    if ((await this.replySendState(sql, c, message_id)).last !== REPLY_STARTED)
      throw new SupportError(
        "send_not_started",
        409,
        "no open send attempt for this reply"
      )
    await this.event(sql, c, type, a, { ...data, message_id })
  }

  /** Last send event type of a reply and how many attempts started. */
  private async replySendState(
    sql: Sql,
    c: CaseRow,
    message_id: string
  ): Promise<{ last: string | null; started: number }> {
    const rows = await sql.execute(
      `select "type" from "support_case_event" where "case_id" = ? and "store_id" = ? and "type" in (?, ?, ?, ?) and "data"->>'message_id' = ? and "deleted_at" is null order by "created_at" asc, "id" asc`,
      [
        c.id,
        c.store_id,
        REPLY_STARTED,
        REPLY_SENT,
        REPLY_FAILED,
        REPLY_UNCERTAIN,
        message_id,
      ]
    )
    return {
      last: rows.length ? rows[rows.length - 1].type : null,
      started: rows.filter((r) => r.type === REPLY_STARTED).length,
    }
  }

  private async draftStateError(
    sql: Sql,
    c: CaseRow,
    message_id: string
  ): Promise<SupportError> {
    const found = await sql.execute(
      `select "direction", "rejected_at" from "support_message" where "id" = ? and "case_id" = ? and "store_id" = ? and "deleted_at" is null`,
      [message_id, c.id, c.store_id]
    )
    if (
      !found[0] ||
      !["outbound_draft", "outbound_approved"].includes(found[0].direction)
    )
      return messageNotFound()
    return new SupportError(
      "draft_already_decided",
      409,
      found[0].rejected_at ? "draft was rejected" : "draft was already approved"
    )
  }

  // ----- knowledge ----------------------------------------------------------------

  /**
   * Creates the next version (max + 1) of a knowledge key for its scope, as
   * `draft`. A per-scope advisory lock keeps versions unique; the migration's
   * unique index is the last line of defence.
   */
  @InjectManager()
  async createKnowledgeDraft(
    input: {
      key: string
      store_id: string | null
      market?: string | null
      language: SupportLanguage
      body: string
      source: string
      owner: string
      effective_from: Date | string
      review_by?: Date | string | null
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<KnowledgeRow> {
    return this.createKnowledgeDraft_(input, sharedContext)
  }

  @InjectTransactionManager()
  protected async createKnowledgeDraft_(
    input: Parameters<SupportModuleService["createKnowledgeDraft"]>[0],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<KnowledgeRow> {
    if (typeof input?.key !== "string" || !KEY.test(input.key)) throw bad("key")
    const store_id =
      input.store_id === null ? null : requireId(input.store_id, "store_id")
    const market = optionalMarket(input.market)
    const language = requireOneOf(input.language, SUPPORT_LANGUAGES, "language")
    const body = requireText(input.body, "body", MAX_BODY_CHARS)
    checkKnowledgeBody(body)
    const source = requireText(input.source, "source", 200)
    const owner = requireText(input.owner, "owner", 200)
    const effective_from = requireDate(input.effective_from, "effective_from")
    const review_by =
      input.review_by == null ? null : requireDate(input.review_by, "review_by")
    if (review_by && review_by.getTime() <= effective_from.getTime())
      throw bad("review_by", "must be after effective_from")
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(`select pg_advisory_xact_lock(hashtext(?))`, [
      `knowledge_item:${input.key}:${store_id ?? ""}:${market ?? ""}:${language}`,
    ])
    const [{ v }] = await sql.execute(
      `select coalesce(max("version"), 0)::int as v from "knowledge_item"
       where "key" = ? and coalesce("store_id", '') = ? and coalesce("market", '') = ? and "language" = ?`,
      [input.key, store_id ?? "", market ?? "", language]
    )
    const rows = await sql.execute(
      `insert into "knowledge_item" ("id", "key", "store_id", "market", "language", "version", "status", "body", "source", "owner", "effective_from", "review_by")
       values (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?) returning *`,
      [
        generateEntityId(undefined, "kitem"),
        input.key,
        store_id,
        market,
        language,
        Number(v) + 1,
        body,
        source,
        owner,
        effective_from,
        review_by,
      ]
    )
    return toKnowledge(rows[0])
  }

  /** Items of the store and of all stores, newest version first. */
  @InjectManager()
  async listKnowledge(
    store_id: string,
    filter: {
      key?: string
      status?: KnowledgeStatus
      language?: SupportLanguage
    } = {},
    page: { limit?: number; offset?: number } = {},
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ items: KnowledgeRow[]; count: number }> {
    requireId(store_id, "store_id")
    const where = [
      `("store_id" = ? or "store_id" is null)`,
      `"deleted_at" is null`,
    ]
    const params: unknown[] = [store_id]
    if (filter.key !== undefined) {
      if (!KEY.test(filter.key)) throw bad("key")
      where.push(`"key" = ?`)
      params.push(filter.key)
    }
    if (filter.status !== undefined) {
      where.push(`"status" = ?`)
      params.push(requireOneOf(filter.status, KNOWLEDGE_STATUSES, "status"))
    }
    if (filter.language !== undefined) {
      where.push(`"language" = ?`)
      params.push(requireOneOf(filter.language, SUPPORT_LANGUAGES, "language"))
    }
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? 50), 1), 100)
    const offset = Math.max(Math.trunc(page.offset ?? 0), 0)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "knowledge_item" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "knowledge_item" where ${cond} order by "key" asc, "version" desc, "id" asc limit ? offset ?`,
      [...params, limit, offset]
    )
    return { items: rows.map(toKnowledge), count: Number(count) }
  }

  /**
   * Approved items of one language that could apply to the store (store or
   * all stores). Time and market filtering is pure (lib/support/tools.ts).
   */
  @InjectManager()
  async approvedKnowledge(
    store_id: string,
    language: SupportLanguage,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<KnowledgeRow[]> {
    requireId(store_id, "store_id")
    requireOneOf(language, SUPPORT_LANGUAGES, "language")
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "knowledge_item" where ("store_id" = ? or "store_id" is null) and "language" = ? and "status" = 'approved' and "deleted_at" is null`,
      [store_id, language]
    )
    return rows.map(toKnowledge)
  }

  /** Approves a draft item (route: admin user only). Items of other stores are 404. */
  @InjectManager()
  async approveKnowledge(
    store_id: string,
    item_id: string,
    user_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<KnowledgeRow> {
    return this.decideKnowledge(
      store_id,
      item_id,
      user_id,
      "approved",
      sharedContext
    )
  }

  /** Retires a draft or approved item (route: admin user only). */
  @InjectManager()
  async retireKnowledge(
    store_id: string,
    item_id: string,
    user_id: string,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<KnowledgeRow> {
    return this.decideKnowledge(
      store_id,
      item_id,
      user_id,
      "retired",
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async decideKnowledge(
    store_id: string,
    item_id: string,
    user_id: string,
    to: "approved" | "retired",
    @MedusaContext() sharedContext: Context = {}
  ): Promise<KnowledgeRow> {
    requireId(store_id, "store_id")
    requireId(item_id, "item_id")
    const user = requireId(user_id, "user_id")
    const sql = sharedContext.transactionManager as unknown as Sql
    if (to === "approved") {
      // The rules may have tightened since the draft was written.
      const item = await sql.execute(
        `select "body" from "knowledge_item" where "id" = ? and ("store_id" = ? or "store_id" is null) and "status" = 'draft' and "deleted_at" is null for update`,
        [item_id, store_id]
      )
      if (item[0]) checkKnowledgeBody(item[0].body)
    }
    const set =
      to === "approved"
        ? `"status" = 'approved', "approved_by" = ?, "approved_at" = now()`
        : `"status" = 'retired', "retired_by" = ?, "retired_at" = now()`
    const from = to === "approved" ? `('draft')` : `('draft', 'approved')`
    const rows = await sql.execute(
      `update "knowledge_item" set ${set}, "updated_at" = now()
       where "id" = ? and ("store_id" = ? or "store_id" is null) and "status" in ${from} and "deleted_at" is null returning *`,
      [user, item_id, store_id]
    )
    if (rows[0]) return toKnowledge(rows[0])
    const found = await sql.execute(
      `select "status" from "knowledge_item" where "id" = ? and ("store_id" = ? or "store_id" is null) and "deleted_at" is null`,
      [item_id, store_id]
    )
    if (!found[0]) throw knowledgeNotFound()
    throw new SupportError(
      "knowledge_state_conflict",
      409,
      `knowledge item is ${found[0].status}`
    )
  }
}

export default SupportModuleService
