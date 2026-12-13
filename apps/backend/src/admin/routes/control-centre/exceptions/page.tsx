import { Badge, Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime, labelOf } from "../../../lib/ac-format"
import { runbookHref } from "../../../lib/ac-runbook"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import {
  actions,
  EXCEPTION_SEVERITIES,
  EXCEPTION_STATUSES,
  GLOBAL_SCOPE,
  NOTE_CODES,
  reads,
  type NoteCode,
} from "../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  DataTable,
  EnumText,
  enumLabel,
  LabelBadge,
  LabeledSelect,
  NeedStore,
  QueryState,
  Section,
} from "../components/ac-ui"

type ExceptionRow = {
  id: string
  kind: string
  severity: string
  status: string
  order_id: string | null
  subject_type: string
  subject_id: string
  reason_code: string
  recommended_action: string | null
  attempts: number
  max_attempts: number
  approval_required: boolean
  created_at: string
}

const OPEN = new Set(["open", "in_progress", "waiting_approval"])

function Row({ store, row }: { store: string; row: ExceptionRow }) {
  const { t } = useTranslation()
  const [note, setNote] = useState<NoteCode>("investigated")
  const active = OPEN.has(row.status)
  return (
    <div className="flex min-w-[15rem] flex-col gap-2">
      <LabeledSelect
        label={t("acControl.exceptions.noteCode")}
        value={note}
        options={NOTE_CODES}
        onChange={(v) => v && setNote(v)}
        optionLabel={(v) => t(`acControl.exceptions.noteCodes.${v}`)}
      />
      <div className="flex flex-wrap gap-2">
        <ConfirmButton
          label={t("acControl.exceptions.acknowledge")}
          request={actions.acknowledgeException(store, row.id)}
          disabled={!active}
        />
        <ConfirmButton
          label={t("acControl.exceptions.addNote")}
          request={actions.noteException(store, row.id, note)}
          disabled={!active}
        />
        <ConfirmButton
          label={t("acControl.exceptions.resolve")}
          request={actions.resolveException(store, row.id, note)}
          disabled={!active}
        />
        <ConfirmButton
          danger
          label={t("acControl.exceptions.dismiss")}
          request={actions.dismissException(store, row.id, note)}
          disabled={!active}
        />
      </div>
    </div>
  )
}

const ExceptionsPage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [status, setStatus] = useState<
    (typeof EXCEPTION_STATUSES)[number] | ""
  >("open")
  const [severity, setSeverity] = useState<
    (typeof EXCEPTION_SEVERITIES)[number] | ""
  >("")
  const q = useAcQuery<{ exceptions: ExceptionRow[]; count: number }>(
    storeId
      ? reads.exceptions(storeId, {
          status: status || undefined,
          severity: severity || undefined,
          limit: 100,
        })
      : null,
    { refetchMs: 60_000 }
  )
  const rows = q.data?.exceptions ?? []
  return (
    <CcShell page="exceptions">
      {!storeId ? (
        <NeedStore />
      ) : (
        <Section
          title={t("acControl.exceptions.queue", { count: q.data?.count ?? 0 })}
          actions={
            <div className="flex flex-wrap gap-3">
              <LabeledSelect
                label={t("acControl.filters.status")}
                value={status}
                options={EXCEPTION_STATUSES}
                optionLabel={(v) => enumLabel(t, v)}
                onChange={setStatus}
                includeEmpty={t("acControl.filters.all")}
              />
              <LabeledSelect
                label={t("acControl.filters.severity")}
                value={severity}
                options={EXCEPTION_SEVERITIES}
                optionLabel={(v) => enumLabel(t, v)}
                onChange={setSeverity}
                includeEmpty={t("acControl.filters.all")}
              />
            </div>
          }
        >
          <Text size="xsmall" className="text-ui-fg-muted">
            {t("acControl.exceptions.acknowledgeNote")}
          </Text>
          <QueryState query={q} empty={rows.length === 0}>
            <DataTable
              caption={t("acControl.pages.exceptions")}
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                {
                  key: "severity",
                  header: t("acControl.exceptions.severity"),
                  cell: (r) => (
                    <Badge
                      size="2xsmall"
                      color={
                        r.severity === "critical"
                          ? "red"
                          : r.severity === "high"
                            ? "orange"
                            : "grey"
                      }
                    >
                      <EnumText value={r.severity} />
                    </Badge>
                  ),
                },
                {
                  key: "kind",
                  header: t("acControl.exceptions.kind"),
                  cell: (r) => (
                    <span className="flex flex-col">
                      <EnumText value={r.kind} />
                      <a
                        href={runbookHref(r.kind)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="txt-compact-xsmall text-ui-fg-interactive"
                      >
                        {t("acControl.exceptions.runbook")}
                      </a>
                    </span>
                  ),
                },
                {
                  key: "status",
                  header: t("acControl.filters.status"),
                  cell: (r) => <EnumText value={r.status} />,
                },
                {
                  key: "subject",
                  header: t("acControl.exceptions.subject"),
                  cell: (r) => (
                    <span className="font-mono txt-compact-xsmall">
                      {r.subject_type}:{r.subject_id}
                      {r.order_id ? ` · ${r.order_id}` : ""}
                    </span>
                  ),
                },
                {
                  key: "reason",
                  header: t("acControl.exceptions.reason"),
                  cell: (r) => (
                    <span>
                      <EnumText value={r.reason_code} />
                      {r.recommended_action ? (
                        <>
                          {" → "}
                          <EnumText value={r.recommended_action} />
                        </>
                      ) : null}
                    </span>
                  ),
                },
                {
                  key: "attempts",
                  header: t("acControl.exceptions.attempts"),
                  cell: (r) => (
                    <span>
                      {r.attempts}/{r.max_attempts}
                    </span>
                  ),
                },
                {
                  key: "created",
                  header: t("acControl.common.created"),
                  cell: (r) => (
                    <span>{formatDateTime(r.created_at, i18n.language)}</span>
                  ),
                },
                {
                  key: "label",
                  header: t("acControl.common.label"),
                  cell: (r) => <LabelBadge label={labelOf(r)} />,
                },
                {
                  key: "actions",
                  header: t("acControl.common.actions"),
                  cell: (r) => <Row store={storeId} row={r} />,
                },
              ]}
            />
          </QueryState>
        </Section>
      )}
    </CcShell>
  )
}

export default ExceptionsPage
