import { Badge, Button, Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime } from "../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import { pendingDrafts } from "../../../lib/ac-overview"
import {
  actions,
  CASE_STATUSES,
  DRAFT_REJECT_REASONS,
  GLOBAL_SCOPE,
  reads,
} from "../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  DataTable,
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
  created_at: string
}
type Message = {
  id: string
  direction: string
  body: string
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
}: {
  store: string
  caseId: string
  m: Message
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
        <ConfirmButton
          danger
          label={t("acControl.support.reject")}
          request={actions.rejectDraft(store, caseId, m.id, reason)}
        />
      </div>
    </li>
  )
}

function CaseDetail({ store, id }: { store: string; id: string }) {
  const { t, i18n } = useTranslation()
  const q = useAcQuery<{ case: Case & { messages: Message[] } }>(
    reads.supportCase(store, id)
  )
  const messages = q.data?.case.messages ?? []
  const drafts = pendingDrafts(messages)
  return (
    <Section title={t("acControl.support.case", { id })}>
      <QueryState query={q}>
        <Text size="small">{t("acControl.support.sendNote")}</Text>
        <Text size="small" weight="plus">
          {t("acControl.support.drafts", { count: drafts.length })}
        </Text>
        <ul className="flex flex-col gap-2">
          {drafts.map((m) => (
            <Draft key={m.id} store={store} caseId={id} m={m} />
          ))}
        </ul>
        <Text size="small" weight="plus">
          {t("acControl.support.history")}
        </Text>
        <ul className="flex flex-col gap-2">
          {messages.map((m) => (
            <li key={m.id} className="rounded-md bg-ui-bg-subtle p-2">
              <Text size="xsmall" className="text-ui-fg-subtle">
                {m.direction} · {formatDateTime(m.created_at, i18n.language)}
                {m.direction === "inbound"
                  ? ` · ${t("acControl.support.untrusted")}`
                  : ""}
              </Text>
              <p className="txt-compact-small whitespace-pre-wrap">{m.body}</p>
            </li>
          ))}
        </ul>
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
                        aria-label={t("acControl.support.openCase", {
                          id: r.id,
                        })}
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
          {selected && <CaseDetail store={storeId} id={selected} />}
        </>
      )}
    </CcShell>
  )
}

export default SupportPage
