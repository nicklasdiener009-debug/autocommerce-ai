import { Badge, Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime, formatMinor, labelOf } from "../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import { SUPPLIER_ATTENTION } from "../../../lib/ac-overview"
import {
  actions,
  GLOBAL_SCOPE,
  reads,
  SUPPLIER_ORDER_STATUSES,
} from "../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  DataTable,
  LabelBadge,
  LabeledSelect,
  NeedStore,
  QueryState,
  Section,
} from "../components/ac-ui"

type SupplierOrder = {
  id: string
  order_id: string
  supplier_id: string
  connector_kind: string
  status: string
  currency: string
  expected_cost_minor: number
  confirmed_cost_minor: number | null
  next_attempt_at: string | null
  created_at: string
}

const ATTENTION = new Set<string>(SUPPLIER_ATTENTION)

const SupplierOrdersPage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [status, setStatus] = useState<
    (typeof SUPPLIER_ORDER_STATUSES)[number] | ""
  >("")
  const q = useAcQuery<{ supplier_orders: SupplierOrder[]; count: number }>(
    storeId
      ? reads.supplierOrders(storeId, {
          status: status || undefined,
          limit: 100,
        })
      : null,
    { refetchMs: 60_000 }
  )
  const rows = q.data?.supplier_orders ?? []
  return (
    <CcShell page="supplierOrders">
      {!storeId ? (
        <NeedStore />
      ) : (
        <Section
          title={t("acControl.supplierOrders.list", {
            count: q.data?.count ?? 0,
          })}
          actions={
            <LabeledSelect
              label={t("acControl.filters.status")}
              value={status}
              options={SUPPLIER_ORDER_STATUSES}
              onChange={setStatus}
              includeEmpty={t("acControl.filters.all")}
            />
          }
        >
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t("acControl.supplierOrders.reconcileNote")}
          </Text>
          <QueryState query={q} empty={rows.length === 0}>
            <DataTable
              caption={t("acControl.pages.supplierOrders")}
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                {
                  key: "id",
                  header: t("acControl.common.id"),
                  cell: (r) => (
                    <span className="font-mono txt-compact-xsmall">{r.id}</span>
                  ),
                },
                {
                  key: "order",
                  header: t("acControl.supplierOrders.order"),
                  cell: (r) => (
                    <span className="font-mono txt-compact-xsmall">
                      {r.order_id}
                    </span>
                  ),
                },
                {
                  key: "supplier",
                  header: t("acControl.supplierOrders.supplier"),
                  cell: (r) => (
                    <span className="font-mono txt-compact-xsmall">
                      {r.supplier_id}
                    </span>
                  ),
                },
                {
                  key: "status",
                  header: t("acControl.filters.status"),
                  cell: (r) => (
                    <Badge
                      size="2xsmall"
                      color={ATTENTION.has(r.status) ? "orange" : "grey"}
                    >
                      {r.status}
                    </Badge>
                  ),
                },
                {
                  key: "label",
                  header: t("acControl.common.label"),
                  cell: (r) => <LabelBadge label={labelOf(r)} />,
                },
                {
                  key: "expected",
                  header: t("acControl.supplierOrders.expected"),
                  cell: (r) => (
                    <span>
                      {formatMinor(
                        r.expected_cost_minor,
                        r.currency,
                        i18n.language
                      )}
                    </span>
                  ),
                },
                {
                  key: "confirmed",
                  header: t("acControl.supplierOrders.confirmed"),
                  cell: (r) => (
                    <span>
                      {formatMinor(
                        r.confirmed_cost_minor,
                        r.currency,
                        i18n.language
                      )}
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
                  key: "actions",
                  header: t("acControl.common.actions"),
                  cell: (r) =>
                    r.status === "submission_uncertain" ? (
                      <ConfirmButton
                        label={t("acControl.supplierOrders.reconcile")}
                        request={actions.reconcileSupplierOrder(storeId, r.id)}
                      />
                    ) : (
                      <span>—</span>
                    ),
                },
              ]}
            />
          </QueryState>
        </Section>
      )}
    </CcShell>
  )
}

export default SupplierOrdersPage
