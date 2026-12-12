import { Badge, Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { formatDateTime } from "../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import {
  actions,
  GLOBAL_SCOPE,
  PRIVACY_REJECT_REASONS,
  PRIVACY_STATUS_FILTERS,
  reads,
  type PrivacyRejectReason,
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

type Row = {
  id: string
  kind: string
  status: string
  identity_state: string
  due_at: string
  overdue: boolean
}

const OPEN = new Set(["received", "verified", "in_progress"])

function Controls({ store, row }: { store: string; row: Row }) {
  const { t } = useTranslation()
  const [reason, setReason] = useState<PrivacyRejectReason>(
    PRIVACY_REJECT_REASONS[0]
  )
  if (!OPEN.has(row.status)) return null
  return (
    <div className="flex flex-wrap items-end gap-2">
      <ConfirmButton
        label={t("acControl.privacy.start")}
        disabled={row.status !== "verified"}
        request={actions.startPrivacyRequest(store, row.id)}
      />
      <LabeledSelect
        label={t("acControl.privacy.reason")}
        value={reason}
        options={PRIVACY_REJECT_REASONS}
        onChange={(v) => v && setReason(v)}
      />
      <ConfirmButton
        danger
        label={t("acControl.privacy.reject")}
        request={actions.rejectPrivacyRequest(store, row.id, reason)}
      />
    </div>
  )
}

const PrivacyPage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [status, setStatus] = useState<string>("")
  const q = useAcQuery<{ requests: Row[]; count: number }>(
    storeId
      ? reads.privacyRequests(storeId, {
          status: status || undefined,
          limit: 100,
        })
      : null,
    { refetchMs: 60_000 }
  )
  const rows = q.data?.requests ?? []
  return (
    <CcShell page="privacy">
      {!storeId ? (
        <NeedStore />
      ) : (
        <Section
          title={t("acControl.privacy.count", { count: q.data?.count ?? 0 })}
        >
          <LabeledSelect
            label={t("acControl.privacy.status")}
            value={status}
            options={PRIVACY_STATUS_FILTERS}
            includeEmpty="-"
            onChange={(v) => setStatus(v)}
          />
          <QueryState query={q} empty={rows.length === 0}>
            <DataTable
              caption={t("acControl.pages.privacy")}
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                {
                  key: "kind",
                  header: t("acControl.privacy.kind"),
                  cell: (r) => <span>{r.kind}</span>,
                },
                {
                  key: "status",
                  header: t("acControl.privacy.status"),
                  cell: (r) => <span>{r.status}</span>,
                },
                {
                  key: "identity",
                  header: t("acControl.privacy.identity"),
                  cell: (r) => <span>{r.identity_state}</span>,
                },
                {
                  key: "due",
                  header: t("acControl.privacy.due"),
                  cell: (r) => (
                    <span className="flex items-center gap-2">
                      {formatDateTime(r.due_at, i18n.language)}
                      {r.overdue ? (
                        <Badge size="2xsmall" color="red">
                          {t("acControl.privacy.overdue")}
                        </Badge>
                      ) : null}
                    </span>
                  ),
                },
                {
                  key: "actions",
                  header: "",
                  cell: (r) => <Controls store={storeId} row={r} />,
                },
              ]}
            />
          </QueryState>
          <Link
            to="/control-centre/privacy/complete"
            className="txt-compact-small text-ui-fg-interactive"
          >
            {t("acControl.privacyComplete.title")}
          </Link>
          <Text size="xsmall" className="text-ui-fg-muted">
            {t("acControl.privacy.note")}
          </Text>
        </Section>
      )}
    </CcShell>
  )
}

export default PrivacyPage
