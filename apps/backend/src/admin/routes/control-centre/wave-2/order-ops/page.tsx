import { Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { formatDateTime } from "../../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../../lib/ac-hooks"
import { ORDER_OPS_STATUS_FILTERS } from "../../../../lib/ac-requests"
import { actions, GLOBAL_SCOPE, reads } from "../../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  DataTable,
  LabeledSelect,
  NeedStore,
  QueryState,
  Section,
} from "../../components/ac-ui"

type Row = {
  id: string
  order_id: string
  status: string
  attempts: number
  last_reason: string | null
  status_changed_at: string
}

const RESUMABLE = new Set(["blocked_by_policy", "manual_intervention"])
const TERMINAL = new Set(["completed", "cancelled"])

const OrderOpsPage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [status, setStatus] = useState<string>("")
  const q = useAcQuery<{ order_ops: Row[]; count: number }>(
    storeId
      ? reads.orderOps(storeId, { status: status || undefined, limit: 100 })
      : null,
    { refetchMs: 30_000 }
  )
  const rows = q.data?.order_ops ?? []
  return (
    <CcShell page="orderOps">
      {!storeId ? (
        <NeedStore />
      ) : (
        <Section
          title={t("acControl.orderOps.count", { count: q.data?.count ?? 0 })}
        >
          <LabeledSelect
            label={t("acControl.orderOps.status")}
            value={status}
            options={ORDER_OPS_STATUS_FILTERS}
            includeEmpty={t("acControl.orderOps.all")}
            onChange={(v) => setStatus(v)}
          />
          <QueryState query={q} empty={rows.length === 0}>
            <DataTable
              caption={t("acControl.pages.orderOps")}
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                {
                  key: "order",
                  header: t("acControl.orderOps.order"),
                  cell: (r) => (
                    <span className="font-mono txt-compact-xsmall">
                      {r.order_id}
                    </span>
                  ),
                },
                {
                  key: "status",
                  header: t("acControl.orderOps.status"),
                  cell: (r) => <span>{r.status}</span>,
                },
                {
                  key: "reason",
                  header: t("acControl.orderOps.reason"),
                  cell: (r) => <span>{r.last_reason ?? ""}</span>,
                },
                {
                  key: "attempts",
                  header: t("acControl.orderOps.attempts"),
                  cell: (r) => <span>{r.attempts}</span>,
                },
                {
                  key: "changed",
                  header: t("acControl.orderOps.changed"),
                  cell: (r) => (
                    <span>
                      {formatDateTime(r.status_changed_at, i18n.language)}
                    </span>
                  ),
                },
                {
                  key: "actions",
                  header: "",
                  cell: (r) => (
                    <div className="flex flex-wrap gap-2">
                      <ConfirmButton
                        label={t("acControl.orderOps.advance")}
                        disabled={TERMINAL.has(r.status)}
                        request={actions.advanceOrder(storeId, r.order_id)}
                      />
                      {RESUMABLE.has(r.status) ? (
                        <ConfirmButton
                          label={t("acControl.orderOps.resume")}
                          request={actions.resumeOrder(storeId, r.order_id)}
                        />
                      ) : null}
                    </div>
                  ),
                },
              ]}
            />
          </QueryState>
          <Link
            to="/control-centre/wave-2/order-ops/notices"
            className="txt-compact-small text-ui-fg-interactive"
          >
            {t("acControl.orderNotices.title")}
          </Link>
          <Text size="xsmall" className="text-ui-fg-muted">
            {t("acControl.orderOps.resumeNote")}
          </Text>
        </Section>
      )}
    </CcShell>
  )
}

export default OrderOpsPage
