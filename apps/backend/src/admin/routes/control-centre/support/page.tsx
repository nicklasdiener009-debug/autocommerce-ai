import { Badge, Button, Text, Textarea, toast } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime } from "../../../lib/ac-format"
import { useAcAction, useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import {
  hasInjectionMarkers,
  replyState,
  waitingLabel,
} from "../../../lib/ac-support"
import { pendingDrafts } from "../../../lib/ac-overview"
import {
  actions,
  CASE_STATUSES,
  DRAFT_REJECT_REASONS,
  ESCALATION_REASONS,
  GLOBAL_SCOPE,
  reads,
} from "../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  DataTable,
  EnumText,
  enumLabel,
  LabeledSelect,
  NeedStore,
  QueryState,
  Section,
} from "../components/ac-ui"

type Case = {
  id: string
  language: string
  channel: string
  category: string | null
  priority: string
  status: string
  identity_state: string
  escalation_reasons: string[]
  signals?: string[]
  order_id?: string | null
  order_path?: string | null
  events?: { type: string; data?: Record<string, unknown> | null }[]
  created_at: string
}
type QueueRow = {
  id: string
  priority: string
  category: string | null
  language: string
  identity_state: string
  reasons: string[]
  signals: string[]
  waiting_minutes: number
  text_excerpt: string
  text_truncated: boolean
  hidden_text_removed: boolean
}
type Message = {
  id: string
  direction: string
  body: string
  body_redacted?: string
  body_truncated?: boolean
  hidden_text_removed?: boolean
  language: string
  evidence_refs: string[] | null
  approved_at: string | null
  rejected_at: string | null
  created_at: string
}

function Draft({
  store,
  caseId,
  m,
  onEdit,
}: {
  store: string
  caseId: string
  m: Message
  onEdit: (body: string) => void
}) {
  const { t } = useTranslation()
  const [reason, setReason] =
    useState<(typeof DRAFT_REJECT_REASONS)[number]>("inaccurate")
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-ui-border-base p-3">
      <Text size="small" className="text-ui-fg-subtle">
        {t("acControl.support.draftMeta", {
          language: m.language,
          refs: (m.evidence_refs ?? []).join(", ") || "—",
        })}
      </Text>
      <p className="txt-compact-small whitespace-pre-wrap">{m.body}</p>
      <div className="flex flex-wrap items-end gap-2">
        <ConfirmButton
          label={t("acControl.support.approve")}
          request={actions.approveDraft(store, caseId, m.id)}
        />
        <LabeledSelect
          label={t("acControl.support.rejectReason")}
          value={reason}
          options={DRAFT_REJECT_REASONS}
          onChange={(v) => v && setReason(v)}
        />
        <Button size="small" variant="secondary" onClick={() => onEdit(m.body)}>
          {t("acControl.support.editDraft")}
        </Button>
        <ConfirmButton
          danger
          label={t("acControl.support.reject")}
          request={actions.rejectDraft(store, caseId, m.id, reason)}
        />
      </div>
    </li>
  )
}

function ApprovedReply({
  store,
  caseId,
  m,
  events,
  injected,
}: {
  store: string
  caseId: string
  m: Message
  events: Case["events"]
  injected: boolean
}) {
  const { t } = useTranslation()
  const [reviewed, setReviewed] = useState(false)
  const s = replyState(events, m.id)
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-ui-border-base p-3">
      <p className="txt-compact-small whitespace-pre-wrap">{m.body}</p>
      {s.state === "sent" ? (
        <Badge size="2xsmall" color="green">
          {t("acControl.support.sent", { mode: s.mode ?? "—" })}
        </Badge>
      ) : s.state === "unknown" ? (
        <Text size="small" className="text-ui-fg-error" role="alert">
          {t("acControl.support.sendUnknown")}
        </Text>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          {injected && (
            <label className="txt-compact-small flex items-center gap-2">
              <input
                type="checkbox"
                checked={reviewed}
                onChange={(e) => setReviewed(e.target.checked)}
              />
              {t("acControl.support.confirmInjection")}
            </label>
          )}
          <ConfirmButton
            label={t("acControl.support.sendReply")}
            disabled={injected && !reviewed}
            disabledReason={t("acControl.support.confirmInjection")}
            request={actions.sendReply(
              store,
              caseId,
              m.id,
              injected && reviewed
            )}
            onDone={(d) => {
              const r = d as { effect_mode?: string; code?: string } | null
              // 202: governance wants an approval first; nothing was sent.
              if (r?.code)
                toast.warning(
                  t("acControl.support.sendRefused", { code: r.code })
                )
              else
                toast.success(
                  t("acControl.support.sendDone", {
                    mode: r?.effect_mode ?? "—",
                  })
                )
            }}
            errorText={(code, status) =>
              status === 403 && code === "forbidden"
                ? t("acControl.support.notAllowed")
                : code
                  ? t("acControl.support.sendRefused", { code })
                  : undefined
            }
          />
        </div>
      )}
    </li>
  )
}

function ReplyBox({
  store,
  caseId,
  text,
  setText,
}: {
  store: string
  caseId: string
  text: string
  setText: (v: string) => void
}) {
  const { t } = useTranslation()
  const action = useAcAction<{ ok?: boolean; prohibited?: string[] }>()
  const [check, setCheck] = useState<string | null>(null)
  const empty = text.trim().length === 0
  const run = async (dry: boolean) => {
    const r = await action.mutateAsync(
      actions.manualDraft(store, caseId, text, dry)
    )
    if (r.ok && dry) {
      const bad = r.data?.prohibited ?? []
      setCheck(
        bad.length
          ? t("acControl.support.checkBlocked", {
              codes: bad.map((c) => enumLabel(t, c)).join(", "),
            })
          : t("acControl.support.checkOk")
      )
    } else if (r.ok) {
      setCheck(t("acControl.support.draftSaved"))
      toast.success(t("acControl.support.draftSaved"))
      setText("")
    } else if (r.code === "draft_blocked") {
      setCheck(t("acControl.support.checkBlocked", { codes: r.message }))
    } else if (r.status === 403) {
      setCheck(t("acControl.support.notAllowed"))
    } else {
      setCheck(
        t("acControl.confirm.failed", {
          status: r.status,
          code: r.code,
          message: r.message,
        })
      )
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <Text size="small" weight="plus">
        {t("acControl.support.reply")}
      </Text>
      <Text size="xsmall" className="text-ui-fg-subtle">
        {t("acControl.support.replyHint")}
      </Text>
      <Textarea
        aria-label={t("acControl.support.reply")}
        rows={6}
        maxLength={4000}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setCheck(null)
        }}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="small"
          variant="secondary"
          disabled={empty || action.isPending}
          onClick={() => run(true)}
        >
          {t("acControl.support.check")}
        </Button>
        <Button
          size="small"
          disabled={empty || action.isPending}
          onClick={() => run(false)}
        >
          {t("acControl.support.saveDraft")}
        </Button>
      </div>
      <span aria-live="polite" className="txt-compact-small text-ui-fg-subtle">
        {check}
      </span>
    </div>
  )
}

function CaseDetail({ store, id }: { store: string; id: string }) {
  const { t, i18n } = useTranslation()
  const q = useAcQuery<{ case: Case & { messages: Message[] } }>(
    reads.supportCase(store, id)
  )
  const [reply, setReply] = useState("")
  const c = q.data?.case
  const messages = c?.messages ?? []
  const drafts = pendingDrafts(messages)
  const approved = messages.filter((m) => m.direction === "outbound_approved")
  const injected =
    c !== undefined &&
    (hasInjectionMarkers(c.signals) ||
      messages.some((m) => m.hidden_text_removed))
  return (
    <Section title={t("acControl.support.case", { id })}>
      <QueryState query={q}>
        {c && (
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              size="2xsmall"
              color={c.status === "escalated" ? "red" : "grey"}
            >
              <EnumText value={c.status} />
            </Badge>
            <Text size="small">
              {t("acControl.support.identityState", {
                state: enumLabel(t, c.identity_state),
              })}
            </Text>
            {c.order_path ? (
              <a
                className="txt-compact-small text-ui-fg-interactive underline"
                href={`/app${c.order_path}`}
              >
                {t("acControl.support.orderOpen")}
              </a>
            ) : (
              <Text size="small" className="text-ui-fg-subtle">
                {t("acControl.support.noOrder")}
              </Text>
            )}
          </div>
        )}
        {c && c.escalation_reasons.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <Text size="small" weight="plus">
              {t("acControl.support.reasons")}
            </Text>
            {c.escalation_reasons.map((r) => (
              <Badge key={r} size="2xsmall" color="orange">
                <EnumText value={r} />
              </Badge>
            ))}
          </div>
        )}
        {injected && (
          <div
            role="alert"
            className="txt-compact-small rounded-md border border-ui-border-error bg-ui-bg-subtle p-2 text-ui-fg-error"
          >
            {t("acControl.support.injectionWarning")}
          </div>
        )}
        <Text size="xsmall" className="text-ui-fg-subtle">
          {t("acControl.support.redactedNote")}
        </Text>
        <Text size="small">{t("acControl.support.sendNote")}</Text>
        <Text size="small" weight="plus">
          {t("acControl.support.drafts", { count: drafts.length })}
        </Text>
        <ul className="flex flex-col gap-2">
          {drafts.map((m) => (
            <Draft
              key={m.id}
              store={store}
              caseId={id}
              m={m}
              onEdit={setReply}
            />
          ))}
        </ul>
        <Text size="small" weight="plus">
          {t("acControl.support.approvedReplies", { count: approved.length })}
        </Text>
        <ul className="flex flex-col gap-2">
          {approved.map((m) => (
            <ApprovedReply
              key={m.id}
              store={store}
              caseId={id}
              m={m}
              events={c?.events}
              injected={injected}
            />
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <ConfirmButton
            label={t("acControl.support.generate")}
            request={actions.generateDraft(store, id)}
          />
          <ConfirmButton
            label={t("acControl.support.resolve")}
            request={actions.resolveCase(store, id)}
          />
          <ConfirmButton
            danger
            label={t("acControl.support.close")}
            request={actions.closeCase(store, id)}
          />
        </div>
        <ReplyBox store={store} caseId={id} text={reply} setText={setReply} />
        <Text size="small" weight="plus">
          {t("acControl.support.history")}
        </Text>
        <ul className="flex flex-col gap-2">
          {messages.map((m) => {
            const inbound = m.direction === "inbound"
            return (
              <li
                key={m.id}
                className={
                  "rounded-md p-2 " +
                  (inbound
                    ? "border border-dashed border-ui-border-strong bg-ui-bg-subtle"
                    : "bg-ui-bg-subtle")
                }
              >
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {m.direction} · {formatDateTime(m.created_at, i18n.language)}
                  {inbound ? ` · ${t("acControl.support.untrusted")}` : ""}
                  {m.hidden_text_removed
                    ? ` · ${t("acControl.support.hiddenRemoved")}`
                    : ""}
                  {m.body_truncated
                    ? ` ${t("acControl.support.truncated")}`
                    : ""}
                </Text>
                <p className="txt-compact-small whitespace-pre-wrap">
                  {inbound ? (m.body_redacted ?? "") : m.body}
                </p>
              </li>
            )
          })}
        </ul>
      </QueryState>
    </Section>
  )
}

function Queue({
  store,
  selected,
  onOpen,
}: {
  store: string
  selected: string | null
  onOpen: (id: string) => void
}) {
  const { t } = useTranslation()
  const [reason, setReason] = useState<
    (typeof ESCALATION_REASONS)[number] | ""
  >("")
  const q = useAcQuery<{
    count: number
    awaiting_classification: number
    queue: QueueRow[]
  }>(reads.supportQueue(store, { reason: reason || undefined, limit: 100 }), {
    refetchMs: 60_000,
  })
  const rows = q.data?.queue ?? []
  return (
    <Section
      title={t("acControl.support.queue", { count: q.data?.count ?? 0 })}
      actions={
        <LabeledSelect
          label={t("acControl.support.reason")}
          value={reason}
          options={ESCALATION_REASONS}
          onChange={setReason}
          includeEmpty={t("acControl.filters.all")}
        />
      }
    >
      {(q.data?.awaiting_classification ?? 0) > 0 && (
        <Text size="small">
          {t("acControl.support.awaitingClassification", {
            count: q.data?.awaiting_classification,
          })}
        </Text>
      )}
      <QueryState query={q} empty={rows.length === 0}>
        <DataTable
          caption={t("acControl.support.queue", { count: q.data?.count ?? 0 })}
          rows={rows}
          rowKey={(r) => r.id}
          columns={[
            {
              key: "age",
              header: t("acControl.support.age"),
              cell: (r) => <span>{waitingLabel(r.waiting_minutes)}</span>,
            },
            {
              key: "priority",
              header: t("acControl.support.priority"),
              cell: (r) => <EnumText value={r.priority} />,
            },
            {
              key: "reasons",
              header: t("acControl.support.reasons"),
              cell: (r) => (
                <span className="flex flex-wrap gap-1">
                  {r.reasons.map((x) => (
                    <Badge key={x} size="2xsmall" color="orange">
                      <EnumText value={x} />
                    </Badge>
                  ))}
                </span>
              ),
            },
            {
              key: "signals",
              header: t("acControl.support.signals"),
              cell: (r) =>
                hasInjectionMarkers(r.signals, r.hidden_text_removed) ? (
                  <Badge size="2xsmall" color="red">
                    {t("acControl.support.untrusted")}
                  </Badge>
                ) : (
                  <span>—</span>
                ),
            },
            {
              key: "excerpt",
              header: t("acControl.support.excerpt"),
              cell: (r) => (
                <span className="txt-compact-small whitespace-pre-wrap">
                  {r.text_excerpt}
                </span>
              ),
            },
            {
              key: "identity",
              header: t("acControl.support.identity"),
              cell: (r) => <EnumText value={r.identity_state} />,
            },
            {
              key: "open",
              header: t("acControl.common.actions"),
              cell: (r) => (
                <Button
                  size="small"
                  variant="transparent"
                  aria-pressed={selected === r.id}
                  onClick={() => onOpen(r.id)}
                >
                  {t("acControl.support.open")}
                </Button>
              ),
            },
          ]}
        />
      </QueryState>
    </Section>
  )
}

const SupportPage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [status, setStatus] = useState<(typeof CASE_STATUSES)[number] | "">("")
  const [selected, setSelected] = useState<string | null>(null)
  const q = useAcQuery<{ cases: Case[]; count: number }>(
    storeId
      ? reads.supportCases(storeId, { status: status || undefined, limit: 100 })
      : null,
    { refetchMs: 60_000 }
  )
  const rows = q.data?.cases ?? []
  return (
    <CcShell page="support">
      {!storeId ? (
        <NeedStore />
      ) : (
        <>
          <Queue store={storeId} selected={selected} onOpen={setSelected} />
          {selected && <CaseDetail store={storeId} id={selected} />}
          <Section
            title={t("acControl.support.cases", { count: q.data?.count ?? 0 })}
            actions={
              <LabeledSelect
                label={t("acControl.filters.status")}
                value={status}
                options={CASE_STATUSES}
                onChange={setStatus}
                includeEmpty={t("acControl.filters.all")}
              />
            }
          >
            <QueryState query={q} empty={rows.length === 0}>
              <DataTable
                caption={t("acControl.pages.support")}
                rows={rows}
                rowKey={(r) => r.id}
                columns={[
                  {
                    key: "created",
                    header: t("acControl.common.created"),
                    cell: (r) => (
                      <span>{formatDateTime(r.created_at, i18n.language)}</span>
                    ),
                  },
                  {
                    key: "status",
                    header: t("acControl.filters.status"),
                    cell: (r) => (
                      <Badge
                        size="2xsmall"
                        color={r.status === "escalated" ? "red" : "grey"}
                      >
                        {r.status}
                      </Badge>
                    ),
                  },
                  {
                    key: "priority",
                    header: t("acControl.support.priority"),
                    cell: (r) => <span>{r.priority}</span>,
                  },
                  {
                    key: "category",
                    header: t("acControl.support.category"),
                    cell: (r) => <span>{r.category ?? "—"}</span>,
                  },
                  {
                    key: "lang",
                    header: t("acControl.support.language"),
                    cell: (r) => <span>{r.language}</span>,
                  },
                  {
                    key: "identity",
                    header: t("acControl.support.identity"),
                    cell: (r) => <span>{r.identity_state}</span>,
                  },
                  {
                    key: "open",
                    header: t("acControl.common.actions"),
                    cell: (r) => (
                      <Button
                        size="small"
                        variant="transparent"
                        aria-pressed={selected === r.id}
                        onClick={() => setSelected(r.id)}
                      >
                        {t("acControl.support.open")}
                      </Button>
                    ),
                  },
                ]}
              />
            </QueryState>
          </Section>
        </>
      )}
    </CcShell>
  )
}

export default SupportPage
