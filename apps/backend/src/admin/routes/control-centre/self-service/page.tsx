import { Badge, Input, Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime } from "../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import {
  actions,
  CANCEL_DECISION_REASONS,
  GLOBAL_SCOPE,
  RETURN_DECISION_REASONS,
  RETURN_STATUS_FILTERS,
  reads,
  type CancelDecision,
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

type ReturnRow = {
  id: string
  order_id: string
  status: string
  reason_code: string
  lines: { order_line_id: string; quantity: number }[]
  created_at: string
}
type CancelRow = {
  order_id: string
  status: string
  last_reason: string | null
  status_changed_at: string
}

const OPEN_RETURN = new Set(["requested", "under_review", "escalated"])

function ReturnControls({ store, row }: { store: string; row: ReturnRow }) {
  const { t } = useTranslation()
  const [approval, setApproval] = useState("")
  const approvalId = approval.trim() || undefined
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Input
        size="small"
        aria-label={t("acControl.selfService.approvalId")}
        placeholder={t("acControl.selfService.approvalId")}
        value={approval}
        onChange={(e) => setApproval(e.target.value)}
      />
      <ConfirmButton
        label={t("acControl.selfService.decisions.authorise")}
        request={actions.decideReturn(
          store,
          row.id,
          "authorise",
          RETURN_DECISION_REASONS.authorise[0],
          approvalId
        )}
      />
      <ConfirmButton
        danger
        label={t("acControl.selfService.decisions.reject")}
        request={actions.decideReturn(
          store,
          row.id,
          "reject",
          RETURN_DECISION_REASONS.reject[0]
        )}
      />
      <ConfirmButton
        label={t("acControl.selfService.decisions.escalate")}
        request={actions.decideReturn(
          store,
          row.id,
          "escalate",
          RETURN_DECISION_REASONS.escalate[0]
        )}
      />
    </div>
  )
}

function CancelControls({ store, row }: { store: string; row: CancelRow }) {
  const { t } = useTranslation()
  const [decline, setDecline] = useState<
    (typeof CANCEL_DECISION_REASONS.decline)[number]
  >(CANCEL_DECISION_REASONS.decline[0])
  const [approval, setApproval] = useState("")
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Input
        size="small"
        aria-label={t("acControl.selfService.approvalId")}
        placeholder={t("acControl.selfService.approvalId")}
        value={approval}
        onChange={(e) => setApproval(e.target.value)}
      />
      <ConfirmButton
        danger
        label={t("acControl.selfService.decisions.approve")}
        request={actions.decideCancel(
          store,
          row.order_id,
          "approve" satisfies CancelDecision,
          CANCEL_DECISION_REASONS.approve[0],
          approval.trim() || undefined
        )}
      />
      <LabeledSelect
        label={t("acControl.selfService.decisionReason")}
        value={decline}
        options={CANCEL_DECISION_REASONS.decline}
        onChange={(v) => v && setDecline(v)}
      />
      <ConfirmButton
        label={t("acControl.selfService.decisions.decline")}
        request={actions.decideCancel(store, row.order_id, "decline", decline)}
      />
    </div>
  )
}

const SelfServicePage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [status, setStatus] =
    useState<(typeof RETURN_STATUS_FILTERS)[number]>("requested")
  const returns = useAcQuery<{ returns: ReturnRow[] }>(
    storeId ? reads.returns(storeId, { status, limit: 100 }) : null,
    { refetchMs: 60_000 }
  )
  const cancels = useAcQuery<{ order_ops: CancelRow[]; count: number }>(
    storeId ? reads.cancelRequests(storeId) : null,
    { refetchMs: 60_000 }
  )
  const returnRows = returns.data?.returns ?? []
  const cancelRows = cancels.data?.order_ops ?? []
  return (
    <CcShell page="selfService">
      {!storeId ? (
        <NeedStore />
      ) : (
        <>
          <Text size="small">{t("acControl.selfService.note")}</Text>
          <Section
            title={t("acControl.selfService.returns", {
              count: returnRows.length,
            })}
            actions={
              <LabeledSelect
                label={t("acControl.filters.status")}
                value={status}
                options={RETURN_STATUS_FILTERS}
                onChange={(v) => v && setStatus(v)}
              />
            }
          >
            <QueryState query={returns} empty={returnRows.length === 0}>
              <DataTable
                caption={t("acControl.selfService.returns", {
                  count: returnRows.length,
                })}
                rows={returnRows}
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
                    key: "order",
                    header: t("acControl.selfService.order"),
                    cell: (r) => <span>{r.order_id}</span>,
                  },
                  {
                    key: "reason",
                    header: t("acControl.selfService.reason"),
                    cell: (r) => <span>{r.reason_code}</span>,
                  },
                  {
                    key: "lines",
                    header: t("acControl.selfService.lines"),
                    cell: (r) => (
                      <span>
                        {(r.lines ?? [])
                          .map((l) => `${l.order_line_id} × ${l.quantity}`)
                          .join(", ")}
                      </span>
                    ),
                  },
                  {
                    key: "status",
                    header: t("acControl.selfService.status"),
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
                    key: "act",
                    header: t("acControl.selfService.decision"),
                    cell: (r) =>
                      OPEN_RETURN.has(r.status) ? (
                        <ReturnControls store={storeId} row={r} />
                      ) : (
                        <span>—</span>
                      ),
                  },
                ]}
              />
            </QueryState>
          </Section>
          <Section
            title={t("acControl.selfService.cancels", {
              count: cancelRows.length,
            })}
          >
            <Text size="small" className="text-ui-fg-subtle">
              {t("acControl.selfService.fulfilmentNote")}
            </Text>
            <QueryState query={cancels} empty={cancelRows.length === 0}>
              <DataTable
                caption={t("acControl.selfService.cancels", {
                  count: cancelRows.length,
                })}
                rows={cancelRows}
                rowKey={(r) => r.order_id}
                columns={[
                  {
                    key: "since",
                    header: t("acControl.common.created"),
                    cell: (r) => (
                      <span>
                        {formatDateTime(r.status_changed_at, i18n.language)}
                      </span>
                    ),
                  },
                  {
                    key: "order",
                    header: t("acControl.selfService.order"),
                    cell: (r) => <span>{r.order_id}</span>,
                  },
                  {
                    key: "reason",
                    header: t("acControl.selfService.reason"),
                    cell: (r) => <span>{r.last_reason ?? "—"}</span>,
                  },
                  {
                    key: "act",
                    header: t("acControl.selfService.decision"),
                    cell: (r) => <CancelControls store={storeId} row={r} />,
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

export default SelfServicePage
