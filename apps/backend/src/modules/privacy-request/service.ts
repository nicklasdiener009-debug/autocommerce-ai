import type { Context } from "@medusajs/framework/types"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
  generateEntityId,
} from "@medusajs/framework/utils"
import IntakeContact from "./models/intake-contact"
import PrivacyRequest from "./models/privacy-request"
import PrivacyRequestEvent from "./models/privacy-request-event"
import RetentionRun from "./models/retention-run"
import { DAY_MS, assertPolicy } from "../../lib/retention/policy"
import {
  MAX_DETAILS_CHARS,
  MAX_VERIFICATION_FAILURES,
  PRIVACY_KINDS,
  PRIVACY_STATUSES,
  PrivacyRequestError,
  REJECT_REASONS,
  retentionNote,
  TERMINAL_STATUSES,
  bad,
  dueDate,
  requireActor,
  requireAdmin,
  requireEmail,
  requireEmailHash,
  requireId,
  requireMove,
  requireOneOf,
  requireResolution,
  type AckStatus,
  type PrivacyActor,
  type PrivacyIdentityState,
  type PrivacyKind,
  type PrivacyStatus,
  type RejectReason,
  type Resolution,
} from "./rules"

/**
 * Outcome of an order-token check run in the app container. `email_hash` is
 * the HMAC of the order's e-mail address (null when the order has none).
 */
export type VerificationResult =
  | { verified: true; order_id: string; email_hash: string | null }
  | { verified: false }

type Sql = { execute(sql: string, params?: unknown[]): Promise<any[]> }
type Language = "nl" | "de" | "en"
const LANGUAGES: readonly Language[] = ["nl", "de", "en"]

export type ContactRow = {
  id: string
  store_id: string
  case_id: string
  email: string | null
  email_hash: string | null
  language: Language
  ack_status: AckStatus
  ack_reason: string | null
  erased_at: Date | null
  created_at: Date
}

export type RequestRow = {
  id: string
  store_id: string
  kind: PrivacyKind
  status: PrivacyStatus
  contact_id: string
  case_id: string | null
  language: Language
  details: string | null
  identity_state: PrivacyIdentityState
  verification_failures: number
  order_id: string | null
  received_at: Date
  due_at: Date
  overdue: boolean
  export_generated_at: Date | null
  resolution: Resolution | null
  reject_reason: RejectReason | null
  retention_note: string | null
  decided_by: string | null
  decided_at: Date | null
  created_at: Date
  updated_at: Date
}

export type RequestEventRow = {
  id: string
  request_id: string
  type: string
  actor_type: PrivacyActor["type"]
  actor_id: string
  data: Record<string, unknown> | null
  created_at: Date
}

/** What the module holds about the requester (export listing, part 1). */
export type ContactExport = {
  contacts: Array<
    Pick<
      ContactRow,
      | "id"
      | "case_id"
      | "email"
      | "language"
      | "ack_status"
      | "erased_at"
      | "created_at"
    >
  >
}

const date = (v: unknown) => (v ? new Date(v as string) : null)
const json = (v: unknown) =>
  typeof v === "string" ? JSON.parse(v) : (v ?? null)

const toContact = (r: Record<string, any>): ContactRow => ({
  id: r.id,
  store_id: r.store_id,
  case_id: r.case_id,
  email: r.email ?? null,
  email_hash: r.email_hash ?? null,
  language: r.language,
  ack_status: r.ack_status,
  ack_reason: r.ack_reason ?? null,
  erased_at: date(r.erased_at),
  created_at: new Date(r.created_at),
})

const toRequest = (r: Record<string, any>, now = new Date()): RequestRow => {
  const due = new Date(r.due_at)
  return {
    id: r.id,
    store_id: r.store_id,
    kind: r.kind,
    status: r.status,
    contact_id: r.contact_id,
    case_id: r.case_id ?? null,
    language: r.language,
    details: r.details ?? null,
    identity_state: r.identity_state,
    verification_failures: Number(r.verification_failures),
    order_id: r.order_id ?? null,
    received_at: new Date(r.received_at),
    due_at: due,
    overdue:
      !TERMINAL_STATUSES.includes(r.status) && due.getTime() < now.getTime(),
    export_generated_at: date(r.export_generated_at),
    resolution: r.resolution ?? null,
    reject_reason: r.reject_reason ?? null,
    retention_note: r.retention_note ?? null,
    decided_by: r.decided_by ?? null,
    decided_at: date(r.decided_at),
    created_at: new Date(r.created_at),
    updated_at: new Date(r.updated_at),
  }
}

const toEvent = (r: Record<string, any>): RequestEventRow => ({
  id: r.id,
  request_id: r.request_id,
  type: r.type,
  actor_type: r.actor_type,
  actor_id: r.actor_id,
  data: json(r.data),
  created_at: new Date(r.created_at),
})

const notFound = () =>
  new PrivacyRequestError(
    "privacy_request_not_found",
    404,
    "privacy request not found"
  )
const contactNotFound = () =>
  new PrivacyRequestError("contact_not_found", 404, "contact not found")

const refuse = async (..._a: unknown[]): Promise<never> => {
  throw new PrivacyRequestError(
    "write_forbidden",
    403,
    "privacy records are written only through the privacy request service"
  )
}
const refuseRead = async (..._a: unknown[]): Promise<never> => {
  throw new PrivacyRequestError(
    "read_forbidden",
    403,
    "privacy records are read only through store-scoped methods"
  )
}

/**
 * Privacy requests and the contact addresses of storefront intake
 * (AG-010-02). Every read and write filters by `store_id`; a record of
 * another store is 404. The generated CRUD methods throw, so nothing writes
 * around the rules; history is append-only.
 */
class PrivacyRequestModuleService extends MedusaService({
  IntakeContact,
  PrivacyRequest,
  PrivacyRequestEvent,
  RetentionRun,
}) {
  createIntakeContacts = refuse
  updateIntakeContacts = refuse
  deleteIntakeContacts = refuse
  softDeleteIntakeContacts = refuse
  restoreIntakeContacts = refuse
  createPrivacyRequests = refuse
  updatePrivacyRequests = refuse
  deletePrivacyRequests = refuse
  softDeletePrivacyRequests = refuse
  restorePrivacyRequests = refuse
  createPrivacyRequestEvents = refuse
  updatePrivacyRequestEvents = refuse
  deletePrivacyRequestEvents = refuse
  softDeletePrivacyRequestEvents = refuse
  restorePrivacyRequestEvents = refuse
  // Unscoped generated readers would bypass the store filter.
  listIntakeContacts = refuseRead
  listAndCountIntakeContacts = refuseRead
  retrieveIntakeContact = refuseRead
  listPrivacyRequests = refuseRead
  listAndCountPrivacyRequests = refuseRead
  retrievePrivacyRequest = refuseRead
  listPrivacyRequestEvents = refuseRead
  listAndCountPrivacyRequestEvents = refuseRead
  retrievePrivacyRequestEvent = refuseRead
  createRetentionRuns = refuse
  updateRetentionRuns = refuse
  deleteRetentionRuns = refuse
  softDeleteRetentionRuns = refuse
  restoreRetentionRuns = refuse
  listRetentionRuns = refuseRead
  listAndCountRetentionRuns = refuseRead
  retrieveRetentionRun = refuseRead

  // ----- contacts -------------------------------------------------------------

  /** Stores the reply address of an intake case (one per case). */
  @InjectManager()
  async recordContact(
    store_id: string,
    input: {
      case_id: string
      email: string
      email_hash: string
      language: Language
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ContactRow> {
    return this.recordContact_(store_id, input, sharedContext)
  }

  @InjectTransactionManager()
  protected async recordContact_(
    store_id: string,
    input: {
      case_id: string
      email: string
      email_hash: string
      language: Language
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ContactRow> {
    requireId(store_id, "store_id")
    const case_id = requireId(input?.case_id, "case_id")
    const email = requireEmail(input?.email)
    const email_hash = requireEmailHash(input?.email_hash)
    const language = requireOneOf(input?.language, LANGUAGES, "language")
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = await sql.execute(
      `insert into "intake_contact" ("id", "store_id", "case_id", "email", "email_hash", "language")
       values (?, ?, ?, ?, ?, ?)
       on conflict ("case_id") where "deleted_at" is null do nothing returning *`,
      [
        generateEntityId(undefined, "icon"),
        store_id,
        case_id,
        email,
        email_hash,
        language,
      ]
    )
    if (!rows[0])
      throw new PrivacyRequestError(
        "contact_exists",
        409,
        "the case already has a contact"
      )
    return toContact(rows[0])
  }

  /** Records once whether the acknowledgement went out; only from `pending`. */
  @InjectManager()
  async setAckOutcome(
    store_id: string,
    contact_id: string,
    outcome: { status: "sent" | "not_sent"; reason: string },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ContactRow> {
    requireId(store_id, "store_id")
    requireId(contact_id, "contact_id")
    const status = requireOneOf(
      outcome?.status,
      ["sent", "not_sent"] as const,
      "status"
    )
    const reason =
      typeof outcome?.reason === "string" &&
      /^[a-z][a-z0-9_:.-]{0,99}$/.test(outcome.reason)
        ? outcome.reason
        : (() => {
            throw bad("reason")
          })()
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `update "intake_contact" set "ack_status" = ?, "ack_reason" = ?, "updated_at" = now()
       where "id" = ? and "store_id" = ? and "ack_status" = 'pending' and "deleted_at" is null returning *`,
      [status, reason, contact_id, store_id]
    )
    if (rows[0]) return toContact(rows[0])
    const [existing] = await sql.execute(
      `select * from "intake_contact" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [contact_id, store_id]
    )
    if (!existing) throw contactNotFound()
    throw new PrivacyRequestError(
      "ack_already_recorded",
      409,
      "the acknowledgement outcome is already recorded"
    )
  }

  // ----- requests -------------------------------------------------------------

  /** Records a privacy request with its due date (receipt + 30 days). */
  @InjectManager()
  async createRequest(
    store_id: string,
    input: {
      kind: PrivacyKind
      contact_id: string
      case_id?: string | null
      details?: string | null
    },
    actor: PrivacyActor,
    now: Date = new Date(),
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    return this.createRequest_(store_id, input, actor, now, sharedContext)
  }

  @InjectTransactionManager()
  protected async createRequest_(
    store_id: string,
    input: {
      kind: PrivacyKind
      contact_id: string
      case_id?: string | null
      details?: string | null
    },
    actor: PrivacyActor,
    now: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    requireId(store_id, "store_id")
    const a = requireActor(actor)
    const kind = requireOneOf(input?.kind, PRIVACY_KINDS, "kind")
    const contact_id = requireId(input?.contact_id, "contact_id")
    const case_id =
      input?.case_id == null ? null : requireId(input.case_id, "case_id")
    let details: string | null = null
    if (input?.details != null) {
      if (
        typeof input.details !== "string" ||
        input.details.length > MAX_DETAILS_CHARS
      )
        throw bad("details")
      details = input.details.trim() || null
    }
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw bad("now")
    const sql = sharedContext.transactionManager as unknown as Sql
    const [contact] = await sql.execute(
      `select * from "intake_contact" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [contact_id, store_id]
    )
    if (!contact) throw contactNotFound()
    if (contact.erased_at)
      throw new PrivacyRequestError(
        "contact_erased",
        409,
        "the contact was erased"
      )
    const rows = await sql.execute(
      `insert into "privacy_request" ("id", "store_id", "kind", "contact_id", "case_id", "language", "details", "received_at", "due_at")
       values (?, ?, ?, ?, ?, ?, ?, ?, ?) returning *`,
      [
        generateEntityId(undefined, "preq"),
        store_id,
        kind,
        contact_id,
        case_id ?? contact.case_id ?? null,
        contact.language,
        details,
        now.toISOString(),
        dueDate(now).toISOString(),
      ]
    )
    const r = toRequest(rows[0], now)
    await this.event(sql, r, "received", a, { kind })
    return r
  }

  /**
   * Outcome of an identity check the caller ran through `order_access`
   * (contract 5.2). Only from `received`; after MAX_VERIFICATION_FAILURES
   * failures no further check is accepted. A valid token verifies only when
   * the order's address hash equals the hash of the request's contact
   * (review IR-W2-01 HIGH-1); a mismatch is recorded as an ordinary failure,
   * without saying which part failed.
   */
  @InjectManager()
  async recordVerification(
    store_id: string,
    request_id: string,
    result: VerificationResult,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    return this.recordVerification_(
      store_id,
      request_id,
      result,
      actor,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async recordVerification_(
    store_id: string,
    request_id: string,
    result: VerificationResult,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    const a = requireActor(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lock(sql, store_id, request_id)
    if (r.status !== "received")
      throw new PrivacyRequestError(
        TERMINAL_STATUSES.includes(r.status)
          ? "request_closed"
          : "already_verified",
        409,
        `a ${r.status} privacy request takes no identity check`
      )
    if (r.verification_failures >= MAX_VERIFICATION_FAILURES)
      throw new PrivacyRequestError(
        "verification_locked",
        409,
        "identity checks are locked after repeated failures"
      )
    let match = false
    let order_id = ""
    if (result?.verified === true) {
      order_id = requireId(result.order_id, "order_id")
      if (result.email_hash !== null) requireEmailHash(result.email_hash)
      const [contact] = await sql.execute(
        `select "email_hash" from "intake_contact" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
        [r.contact_id, store_id]
      )
      match =
        typeof result.email_hash === "string" &&
        typeof contact?.email_hash === "string" &&
        contact.email_hash === result.email_hash
    }
    if (match) {
      const rows = await sql.execute(
        `update "privacy_request" set "status" = 'verified', "identity_state" = 'verified_order_token', "order_id" = ?, "updated_at" = now()
         where "id" = ? returning *`,
        [order_id, r.id]
      )
      const out = toRequest(rows[0])
      await this.event(sql, out, "identity_verified", a, { order_id })
      return out
    }
    const rows = await sql.execute(
      `update "privacy_request" set "identity_state" = 'failed', "verification_failures" = "verification_failures" + 1, "updated_at" = now()
       where "id" = ? returning *`,
      [r.id]
    )
    const out = toRequest(rows[0])
    await this.event(sql, out, "identity_failed", a, {
      failures: out.verification_failures,
    })
    return out
  }

  /** verified → in_progress (admin user). */
  @InjectManager()
  async startRequest(
    store_id: string,
    request_id: string,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    return this.startRequest_(store_id, request_id, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async startRequest_(
    store_id: string,
    request_id: string,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    const a = requireAdmin(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lock(sql, store_id, request_id)
    requireMove(r.status, "in_progress")
    const rows = await sql.execute(
      `update "privacy_request" set "status" = 'in_progress', "updated_at" = now() where "id" = ? returning *`,
      [r.id]
    )
    const out = toRequest(rows[0])
    await this.event(sql, out, "started", a, {})
    return out
  }

  /**
   * The contact data this module holds about the requester (all contacts of
   * the store with the same address hash), for an in-progress request. Stamps
   * `export_generated_at`; the listing itself is never stored or sent.
   */
  @InjectManager()
  async exportContacts(
    store_id: string,
    request_id: string,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ request: RequestRow } & ContactExport> {
    return this.exportContacts_(store_id, request_id, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async exportContacts_(
    store_id: string,
    request_id: string,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ request: RequestRow } & ContactExport> {
    const a = requireAdmin(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lock(sql, store_id, request_id)
    if (r.status !== "in_progress")
      throw new PrivacyRequestError(
        "not_in_progress",
        409,
        "an export needs a verified, started privacy request"
      )
    const contacts = await this.requesterContacts(sql, r)
    const rows = await sql.execute(
      `update "privacy_request" set "export_generated_at" = now(), "updated_at" = now() where "id" = ? returning *`,
      [r.id]
    )
    const out = toRequest(rows[0])
    await this.event(sql, out, "export_generated", a, {
      contacts: contacts.length,
    })
    return {
      request: out,
      contacts: contacts.map((c) => ({
        id: c.id,
        case_id: c.case_id,
        email: c.email,
        language: c.language,
        ack_status: c.ack_status,
        erased_at: c.erased_at,
        created_at: c.created_at,
      })),
    }
  }

  /**
   * What a deletion must erase outside this module (SEC-W2-05): the support
   * case ids of the requester's contacts in this store and their addresses
   * (for cases opened by admin manual intake, which hold only a sender hash).
   * Same gates as completion (admin user, in_progress, a kind that a deletion
   * closes), so an unverified request never reaches the redaction. Read-only.
   * The caller redacts, then passes the case ids to `completeRequest`, which
   * re-checks them under its lock (IR-W2-50 F2).
   */
  @InjectManager()
  async erasureTargets(
    store_id: string,
    request_id: string,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ErasureTargets> {
    return this.erasureTargets_(store_id, request_id, actor, sharedContext)
  }

  @InjectTransactionManager()
  protected async erasureTargets_(
    store_id: string,
    request_id: string,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<ErasureTargets> {
    requireAdmin(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lock(sql, store_id, request_id)
    requireMove(r.status, "completed")
    requireResolution(r.kind, "contact_data_erased")
    return erasureTargetsOf(await this.requesterContacts(sql, r))
  }

  /**
   * in_progress → completed (admin user). `export_provided` needs a generated
   * export; `contact_data_erased` erases every contact of the requester in
   * this store (never orders); `corrected` replaces the address on them.
   */
  @InjectManager()
  async completeRequest(
    store_id: string,
    request_id: string,
    input: {
      resolution: Resolution
      corrected_email?: string
      corrected_email_hash?: string
      /**
       * Required for `contact_data_erased` (SEC-W2-05, IR-W2-50 F4): the
       * case ids from `erasureTargets` whose support data the caller already
       * redacted, and how many messages that changed.
       */
      erasure?: { case_ids: readonly string[]; messages_redacted: number }
    },
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    return this.completeRequest_(
      store_id,
      request_id,
      input,
      actor,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async completeRequest_(
    store_id: string,
    request_id: string,
    input: {
      resolution: Resolution
      corrected_email?: string
      corrected_email_hash?: string
      /**
       * Required for `contact_data_erased` (SEC-W2-05, IR-W2-50 F4): the
       * case ids from `erasureTargets` whose support data the caller already
       * redacted, and how many messages that changed.
       */
      erasure?: { case_ids: readonly string[]; messages_redacted: number }
    },
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    const a = requireAdmin(actor)
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lock(sql, store_id, request_id)
    requireMove(r.status, "completed")
    const resolution = requireResolution(r.kind, input?.resolution)
    let affected = 0
    if (resolution === "export_provided" && !r.export_generated_at)
      throw new PrivacyRequestError(
        "export_missing",
        409,
        "generate the export before completing an access request"
      )
    const contacts = await this.requesterContacts(sql, r)
    const ids = contacts.map((c) => c.id)
    let messagesRedacted = 0
    if (resolution === "contact_data_erased") {
      const erasure = requireErasure(input?.erasure)
      // IR-W2-50 F2: a contact (case) that arrived after the caller's
      // redaction would be erased here with its messages kept; refuse, and
      // the caller redacts again with the current targets.
      const want = erasureTargetsOf(contacts).case_ids
      const done = new Set(erasure.case_ids)
      if (want.some((id) => !done.has(id)))
        throw new PrivacyRequestError(
          "erasure_targets_changed",
          409,
          "the requester's support cases changed; redact again and retry"
        )
      messagesRedacted = erasure.messages_redacted
    }
    if (resolution === "contact_data_erased" && ids.length) {
      const rows = await sql.execute(
        `update "intake_contact" set "email" = null, "email_hash" = null, "erased_at" = now(), "updated_at" = now()
         where "store_id" = ? and "id" in (?) and "erased_at" is null returning "id"`,
        [store_id, ids]
      )
      affected = rows.length
    }
    if (resolution === "corrected") {
      const email = requireEmail(input?.corrected_email, "corrected_email")
      const hash = requireEmailHash(input?.corrected_email_hash)
      if (!ids.length)
        throw new PrivacyRequestError(
          "nothing_to_correct",
          409,
          "no stored contact to correct"
        )
      const rows = await sql.execute(
        `update "intake_contact" set "email" = ?, "email_hash" = ?, "updated_at" = now()
         where "store_id" = ? and "id" in (?) and "erased_at" is null returning "id"`,
        [email, hash, store_id, ids]
      )
      affected = rows.length
    }
    const rows = await sql.execute(
      `update "privacy_request" set "status" = 'completed', "resolution" = ?, "retention_note" = ?, "decided_by" = ?, "decided_at" = now(), "updated_at" = now()
       where "id" = ? returning *`,
      [resolution, retentionNote(resolution), a.id, r.id]
    )
    const out = toRequest(rows[0])
    await this.event(sql, out, "completed", a, {
      resolution,
      contacts_changed: affected,
      ...(resolution === "contact_data_erased"
        ? { messages_redacted: messagesRedacted }
        : {}),
    })
    return out
  }

  /** Any open status → rejected (admin user), with a reason code. */
  @InjectManager()
  async rejectRequest(
    store_id: string,
    request_id: string,
    reason: RejectReason,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    return this.rejectRequest_(
      store_id,
      request_id,
      reason,
      actor,
      sharedContext
    )
  }

  @InjectTransactionManager()
  protected async rejectRequest_(
    store_id: string,
    request_id: string,
    reason: RejectReason,
    actor: PrivacyActor,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<RequestRow> {
    const a = requireAdmin(actor)
    const why = requireOneOf(reason, REJECT_REASONS, "reason")
    const sql = sharedContext.transactionManager as unknown as Sql
    const r = await this.lock(sql, store_id, request_id)
    requireMove(r.status, "rejected")
    const rows = await sql.execute(
      `update "privacy_request" set "status" = 'rejected', "reject_reason" = ?, "decided_by" = ?, "decided_at" = now(), "updated_at" = now()
       where "id" = ? returning *`,
      [why, a.id, r.id]
    )
    const out = toRequest(rows[0])
    await this.event(sql, out, "rejected", a, { reason: why })
    return out
  }

  /** A request with its contact and history; 404 outside the store. */
  @InjectManager()
  async getRequest(
    store_id: string,
    request_id: string,
    now: Date = new Date(),
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    RequestRow & { contact: ContactRow | null; events: RequestEventRow[] }
  > {
    requireId(store_id, "store_id")
    requireId(request_id, "request_id")
    const sql = sharedContext.manager as unknown as Sql
    const [row] = await sql.execute(
      `select * from "privacy_request" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [request_id, store_id]
    )
    if (!row) throw notFound()
    const [contact] = await sql.execute(
      `select * from "intake_contact" where "id" = ? and "store_id" = ? and "deleted_at" is null`,
      [row.contact_id, store_id]
    )
    const events = await sql.execute(
      `select * from "privacy_request_event" where "request_id" = ? and "store_id" = ? and "deleted_at" is null order by "created_at" asc, "id" asc`,
      [request_id, store_id]
    )
    return {
      ...toRequest(row, now),
      contact: contact ? toContact(contact) : null,
      events: events.map(toEvent),
    }
  }

  /** Requests of the store, earliest due first. */
  @InjectManager()
  async listRequests(
    store_id: string,
    filter: { status?: PrivacyStatus; kind?: PrivacyKind; overdue?: boolean },
    page: { limit?: number; offset?: number } = {},
    now: Date = new Date(),
    @MedusaContext() sharedContext: Context = {}
  ): Promise<{ requests: RequestRow[]; count: number }> {
    requireId(store_id, "store_id")
    const where = [`"store_id" = ?`, `"deleted_at" is null`]
    const params: unknown[] = [store_id]
    if (filter?.status !== undefined) {
      where.push(`"status" = ?`)
      params.push(requireOneOf(filter.status, PRIVACY_STATUSES, "status"))
    }
    if (filter?.kind !== undefined) {
      where.push(`"kind" = ?`)
      params.push(requireOneOf(filter.kind, PRIVACY_KINDS, "kind"))
    }
    if (filter?.overdue === true) {
      where.push(`"status" not in ('completed', 'rejected') and "due_at" < ?`)
      params.push(now.toISOString())
    }
    const limit = Math.min(Math.max(Math.trunc(page.limit ?? 50), 1), 100)
    const offset = Math.max(Math.trunc(page.offset ?? 0), 0)
    const sql = sharedContext.manager as unknown as Sql
    const cond = where.join(" and ")
    const [{ count }] = await sql.execute(
      `select count(*)::int as count from "privacy_request" where ${cond}`,
      params
    )
    const rows = await sql.execute(
      `select * from "privacy_request" where ${cond} order by "due_at" asc, "id" asc limit ? offset ?`,
      [...params, limit, offset]
    )
    return {
      requests: rows.map((r) => toRequest(r, now)),
      count: Number(count),
    }
  }

  // ----- internals --------------------------------------------------------------

  private async lock(
    sql: Sql,
    store_id: string,
    request_id: string
  ): Promise<RequestRow> {
    requireId(store_id, "store_id")
    requireId(request_id, "request_id")
    const [row] = await sql.execute(
      `select * from "privacy_request" where "id" = ? and "store_id" = ? and "deleted_at" is null for update`,
      [request_id, store_id]
    )
    if (!row) throw notFound()
    return toRequest(row)
  }

  /**
   * Retention sweep (docs/operations/data-retention.md), in batches of
   * `batch` rows, one transaction per batch, rows locked with SKIP LOCKED, so
   * a first run over a large backlog is resumable and holds no long locks.
   * - Contact addresses older than `contact_email_days` are erased, except
   *   when the contact's support case is still open (any status but resolved
   *   or closed; reads the support_case table), or when any contact with the
   *   same address hash has an open privacy request.
   * - Free text of requests decided more than `privacy_details_days` ago is
   *   cleared.
   * `dry` only counts what would change. Works across stores. Counts only.
   */
  async purgeExpired(
    now: Date,
    policy: { contact_email_days: number; privacy_details_days: number },
    opts: { dry?: boolean; batch?: number; max_batches?: number } = {}
  ): Promise<{ contacts_erased: number; privacy_details_cleared: number }> {
    assertPolicy(policy)
    const batch = Math.min(Math.max(Math.trunc(opts.batch ?? 500), 1), 5000)
    const maxBatches = opts.max_batches ?? 200
    const contactCut = new Date(
      now.getTime() - policy.contact_email_days * DAY_MS
    )
    const detailsCut = new Date(
      now.getTime() - policy.privacy_details_days * DAY_MS
    )
    const out = { contacts_erased: 0, privacy_details_cleared: 0 }
    if (opts.dry) {
      const c = await this.countContacts(contactCut)
      const d = await this.countDetails(detailsCut)
      return { contacts_erased: c, privacy_details_cleared: d }
    }
    for (let i = 0; i < maxBatches; i++) {
      const n = await this.eraseContactsBatch(now, contactCut, batch)
      out.contacts_erased += n
      if (n < batch) break
    }
    for (let i = 0; i < maxBatches; i++) {
      const n = await this.clearDetailsBatch(detailsCut, batch)
      out.privacy_details_cleared += n
      if (n < batch) break
    }
    return out
  }

  private static readonly DUE_CONTACTS = `c."erased_at" is null and c."deleted_at" is null and c."created_at" < ?
    and not exists (select 1 from "support_case" sc
      where sc."id" = c."case_id" and sc."deleted_at" is null and sc."status" not in ('resolved', 'closed'))
    and not exists (select 1 from "privacy_request" r
      join "intake_contact" o on o."id" = r."contact_id"
      where r."deleted_at" is null and r."status" not in ('completed', 'rejected')
        and (o."id" = c."id" or (o."email_hash" is not null and o."email_hash" = c."email_hash" and o."store_id" = c."store_id")))`

  @InjectManager()
  protected async countContacts(
    cut: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select count(*)::int as n from "intake_contact" c where ${PrivacyRequestModuleService.DUE_CONTACTS}`,
      [cut]
    )
    return Number(rows[0].n)
  }

  @InjectManager()
  protected async countDetails(
    cut: Date,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select count(*)::int as n from "privacy_request" where "details" is not null and "deleted_at" is null and "status" in ('completed', 'rejected') and "decided_at" < ?`,
      [cut]
    )
    return Number(rows[0].n)
  }

  @InjectTransactionManager()
  protected async eraseContactsBatch(
    now: Date,
    cut: Date,
    batch: number,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = await sql.execute(
      `update "intake_contact" set "email" = null, "email_hash" = null, "erased_at" = ?, "updated_at" = now()
       where "id" in (select c."id" from "intake_contact" c where ${PrivacyRequestModuleService.DUE_CONTACTS}
         order by c."created_at", c."id" limit ? for update of c skip locked)
       returning "id"`,
      [now, cut, batch]
    )
    return rows.length
  }

  @InjectTransactionManager()
  protected async clearDetailsBatch(
    cut: Date,
    batch: number,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<number> {
    const sql = sharedContext.transactionManager as unknown as Sql
    const rows = await sql.execute(
      `update "privacy_request" set "details" = null, "updated_at" = now()
       where "id" in (select "id" from "privacy_request"
         where "details" is not null and "deleted_at" is null and "status" in ('completed', 'rejected') and "decided_at" < ?
         order by "decided_at", "id" limit ? for update skip locked)
       returning "id"`,
      [cut, batch]
    )
    return rows.length
  }

  /** Case ids that have an open privacy request (support text of these is kept). */
  @InjectManager()
  async openRequestCaseIds(
    @MedusaContext() sharedContext: Context = {}
  ): Promise<string[]> {
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select r."case_id" as id from "privacy_request" r where r."deleted_at" is null and r."status" not in ('completed', 'rejected') and r."case_id" is not null
       union select c."case_id" from "intake_contact" c join "privacy_request" r on r."contact_id" = c."id"
         where r."deleted_at" is null and r."status" not in ('completed', 'rejected')`
    )
    return rows.map((r) => r.id)
  }

  /** One audit row per job run: mode and counts, never values. */
  @InjectTransactionManager()
  async recordRetentionRun(
    run: {
      mode: "dry" | "on"
      contacts_erased: number
      support_messages_redacted: number
      privacy_details_cleared: number
      order_emails_anonymised?: number
      failed_steps: number
    },
    @MedusaContext() sharedContext: Context = {}
  ): Promise<void> {
    const sql = sharedContext.transactionManager as unknown as Sql
    await sql.execute(
      `insert into "retention_run" ("id", "mode", "contacts_erased", "support_messages_redacted", "privacy_details_cleared", "order_emails_anonymised", "failed_steps") values (?, ?, ?, ?, ?, ?, ?)`,
      [
        generateEntityId(undefined, "rrun"),
        run.mode,
        run.contacts_erased,
        run.support_messages_redacted,
        run.privacy_details_cleared,
        run.order_emails_anonymised ?? 0,
        run.failed_steps,
      ]
    )
  }

  /** Newest retention runs for the admin report: counts only, never values. */
  @InjectManager()
  async recentRetentionRuns(
    limit = 20,
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    Array<{
      id: string
      mode: string
      contacts_erased: number
      support_messages_redacted: number
      privacy_details_cleared: number
      failed_steps: number
      created_at: string
    }>
  > {
    const n = Math.min(Math.max(Math.trunc(limit), 1), 100)
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select "id", "mode", "contacts_erased", "support_messages_redacted", "privacy_details_cleared", "failed_steps", "created_at" from "retention_run" order by "created_at" desc limit ?`,
      [n]
    )
    return rows.map((r: any) => ({
      ...r,
      created_at: new Date(r.created_at).toISOString(),
    }))
  }

  /** Every request about the requester's contacts (export listing, part 2). */
  @InjectManager()
  async exportRequests(
    store_id: string,
    contact_ids: string[],
    @MedusaContext() sharedContext: Context = {}
  ): Promise<
    Array<
      Pick<
        RequestRow,
        | "id"
        | "kind"
        | "status"
        | "received_at"
        | "due_at"
        | "details"
        | "resolution"
        | "reject_reason"
        | "decided_at"
      >
    >
  > {
    if (!contact_ids.length) return []
    const sql = sharedContext.manager as unknown as Sql
    const rows = await sql.execute(
      `select * from "privacy_request" where "store_id" = ? and "contact_id" in (?) and "deleted_at" is null order by "received_at" asc, "id" asc`,
      [store_id, contact_ids]
    )
    return rows.map((r) => {
      const x = toRequest(r)
      return {
        id: x.id,
        kind: x.kind,
        status: x.status,
        received_at: x.received_at,
        due_at: x.due_at,
        details: x.details,
        resolution: x.resolution,
        reject_reason: x.reject_reason,
        decided_at: x.decided_at,
      }
    })
  }

  /** The request's own contact plus every contact of the store with its address hash. */
  private async requesterContacts(
    sql: Sql,
    r: RequestRow
  ): Promise<ContactRow[]> {
    const rows = await sql.execute(
      `select c.* from "intake_contact" c
       where c."store_id" = ? and c."deleted_at" is null and (
         c."id" = ? or (c."email_hash" is not null and c."email_hash" =
           (select o."email_hash" from "intake_contact" o where o."id" = ? and o."store_id" = ?))
       ) order by c."created_at" asc, c."id" asc`,
      [r.store_id, r.contact_id, r.contact_id, r.store_id]
    )
    return rows.map(toContact)
  }

  private async event(
    sql: Sql,
    r: Pick<RequestRow, "id" | "store_id">,
    type: string,
    actor: PrivacyActor,
    data: Record<string, unknown>
  ) {
    await sql.execute(
      `insert into "privacy_request_event" ("id", "request_id", "store_id", "type", "actor_type", "actor_id", "data") values (?, ?, ?, ?, ?, ?, ?::jsonb)`,
      [
        generateEntityId(undefined, "prev"),
        r.id,
        r.store_id,
        type,
        actor.type,
        actor.id,
        JSON.stringify(data),
      ]
    )
  }
}

export default PrivacyRequestModuleService

export type ErasureTargets = { case_ids: string[]; emails: string[] }

function erasureTargetsOf(contacts: ContactRow[]): ErasureTargets {
  const uniq = (xs: (string | null | undefined)[]) =>
    [...new Set(xs.filter((x): x is string => !!x))].sort()
  return {
    case_ids: uniq(contacts.map((c) => c.case_id)),
    emails: uniq(contacts.map((c) => c.email)),
  }
}

/** IR-W2-50 F4: an erasure completes only with the caller's redaction result. */
function requireErasure(e: unknown): {
  case_ids: readonly string[]
  messages_redacted: number
} {
  const x = e as { case_ids?: unknown; messages_redacted?: unknown } | undefined
  if (
    !x ||
    !Array.isArray(x.case_ids) ||
    !x.case_ids.every((id) => typeof id === "string") ||
    typeof x.messages_redacted !== "number" ||
    !Number.isSafeInteger(x.messages_redacted) ||
    x.messages_redacted < 0
  )
    throw bad("erasure", "must hold the redacted case ids and count")
  return x as { case_ids: readonly string[]; messages_redacted: number }
}
