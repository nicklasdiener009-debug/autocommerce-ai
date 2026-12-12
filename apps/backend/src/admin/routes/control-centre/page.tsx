import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Text } from "@medusajs/ui"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { formatMinor } from "../../lib/ac-format"
import { useAcQuery, useCapability, useStoreScope } from "../../lib/ac-hooks"
import { wave2Area } from "../../lib/ac-capability"
import {
  budgetState,
  cappedCount,
  countBy,
  globalPaused,
  type BudgetLike,
  type PauseLike,
} from "../../lib/ac-overview"
import { GLOBAL_SCOPE, reads } from "../../lib/ac-requests"
import { OwnerOverview } from "./components/owner-overview"
import {
  CcShell,
  LabelBadge,
  NeedStore,
  QueryState,
  Section,
} from "./components/ac-ui"

type Count = { count: number }

function Tile({
  title,
  value,
  to,
  label = "actual" as const,
  alert = false,
}: {
  title: string
  value: string
  to: string
  label?: "actual" | "simulated"
  /** Highlights a count that needs a person (non-zero). */
  alert?: boolean
}) {
  return (
    <Link
      to={to}
      className={
        "flex flex-col gap-1 rounded-lg border p-3 outline-none hover:bg-ui-bg-base-hover focus-visible:shadow-borders-focus " +
        (alert
          ? "border-ui-border-error bg-ui-bg-subtle"
          : "border-ui-border-base")
      }
    >
      <Text size="small" className="text-ui-fg-subtle">
        {title}
      </Text>
      <span className="flex items-center gap-2">
        <Text
          size="xlarge"
          weight="plus"
          className={alert ? "text-ui-fg-error" : undefined}
        >
          {value}
        </Text>
        <LabelBadge label={label} />
      </span>
    </Link>
  )
}

const OverviewPage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const open = useAcQuery<Count>(
    storeId ? reads.exceptions(storeId, { status: "open", limit: 1 }) : null,
    { refetchMs: 60_000 }
  )
  const critical = useAcQuery<Count>(
    storeId
      ? reads.exceptions(storeId, {
          status: "open",
          severity: "critical",
          limit: 1,
        })
      : null
  )
  const approvals = useAcQuery<{ approvals: unknown[] }>(
    store ? reads.approvals(store, { decision: "pending", limit: 100 }) : null
  )
  const pauses = useAcQuery<{ current: PauseLike[] }>(reads.pauses())
  const alerts = useAcQuery<{
    alerts: { rule: string; key: string; severity: string; summary: string }[]
  }>(reads.alerts(), { refetchMs: 60_000 })
  const budgets = useAcQuery<{ budgets: BudgetLike[] }>(
    store ? reads.budgets(store) : null
  )
  const overruns = useAcQuery<{ reservations: unknown[] }>(
    store ? reads.reservations(store, { overrun: true }) : null
  )
  const uncertain = useAcQuery<Count>(
    storeId
      ? reads.supplierOrders(storeId, {
          status: "submission_uncertain",
          limit: 1,
        })
      : null
  )
  const manual = useAcQuery<Count>(
    storeId
      ? reads.supplierOrders(storeId, {
          status: "manual_intervention",
          limit: 1,
        })
      : null
  )
  const escalated = useAcQuery<Count>(
    storeId
      ? reads.supportCases(storeId, { status: "escalated", limit: 1 })
      : null
  )
  const ceoArea = wave2Area("commerce-ceo")!
  // The state read needs a store (400 store_id otherwise): no call in the global view.
  const ceo = useCapability(ceoArea, storeId ?? undefined, !!storeId)

  const activePauses = (pauses.data?.current ?? []).filter((p) => p.active)
  const budgetRows = budgets.data?.budgets ?? []
  const states = countBy(budgetRows, (b) => budgetState(b))
  const n = (q: { data?: Count }) => (q.data ? String(q.data.count) : "—")

  return (
    <CcShell page="overview" allowGlobal>
      <OwnerOverview />
      <Section title={t("acControl.overview.alerts")}>
        <QueryState query={alerts}>
          {(alerts.data?.alerts ?? []).length === 0 ? (
            <Text role="status" size="small">
              {t("acControl.overview.noAlerts")}
            </Text>
          ) : (
            <ul role="alert" className="list-disc pl-5">
              {(alerts.data?.alerts ?? []).map((a) => (
                <li key={`${a.rule}:${a.key}`}>
                  <Text size="small" className="text-ui-fg-error" weight="plus">
                    {a.severity}: {a.summary}
                  </Text>
                </li>
              ))}
            </ul>
          )}
        </QueryState>
      </Section>
      <Section title={t("acControl.overview.pauses")}>
        <QueryState query={pauses}>
          {globalPaused(activePauses) ? (
            <Text role="status" className="text-ui-fg-error" weight="plus">
              {t("acControl.overview.globalPaused")}
            </Text>
          ) : (
            <Text role="status">
              {t("acControl.overview.activePauses", {
                count: activePauses.length,
              })}
            </Text>
          )}
          <ul className="list-disc pl-5">
            {activePauses.map((p) => (
              <li key={`${p.scope}:${p.target ?? ""}`}>
                <Text size="small">
                  {t(`acControl.pauses.scopes.${p.scope}`)}
                  {p.target ? ` (${p.target})` : ""}
                </Text>
              </li>
            ))}
          </ul>
        </QueryState>
      </Section>
      {!store ? (
        <NeedStore />
      ) : (
        <>
          <Section title={t("acControl.overview.attention")}>
            {!storeId && (
              <Text size="small" className="text-ui-fg-subtle">
                {t("acControl.overview.globalOnly")}
              </Text>
            )}
            <QueryState query={approvals}>
              <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4">
                {storeId && (
                  <Tile
                    title={t("acControl.overview.openExceptions")}
                    alert={Number(open.data?.count ?? 0) > 0}
                    value={n(open)}
                    to="/control-centre/exceptions"
                  />
                )}
                {storeId && (
                  <Tile
                    title={t("acControl.overview.criticalExceptions")}
                    alert={Number(critical.data?.count ?? 0) > 0}
                    value={n(critical)}
                    to="/control-centre/exceptions"
                  />
                )}
                <Tile
                  title={t("acControl.overview.pendingApprovals")}
                  alert={(approvals.data?.approvals.length ?? 0) > 0}
                  value={cappedCount(approvals.data?.approvals, 100)}
                  to="/control-centre/approvals"
                />
                <Tile
                  title={t("acControl.overview.overruns")}
                  alert={(overruns.data?.reservations.length ?? 0) > 0}
                  value={cappedCount(overruns.data?.reservations, 100)}
                  to="/control-centre/budgets"
                />
                {storeId && (
                  <Tile
                    title={t("acControl.overview.uncertainSupplier")}
                    alert={Number(uncertain.data?.count ?? 0) > 0}
                    value={n(uncertain)}
                    to="/control-centre/supplier-orders"
                  />
                )}
                {storeId && (
                  <Tile
                    title={t("acControl.overview.manualSupplier")}
                    alert={Number(manual.data?.count ?? 0) > 0}
                    value={n(manual)}
                    to="/control-centre/supplier-orders"
                  />
                )}
                {storeId && (
                  <Tile
                    title={t("acControl.overview.escalatedCases")}
                    alert={Number(escalated.data?.count ?? 0) > 0}
                    value={n(escalated)}
                    to="/control-centre/support"
                  />
                )}
              </div>
            </QueryState>
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.overview.attentionNote")}
            </Text>
          </Section>
          <Section title={t("acControl.overview.budgets")}>
            <QueryState query={budgets} empty={budgetRows.length === 0}>
              <Text size="small">
                {t("acControl.overview.budgetSummary", {
                  over: states.over ?? 0,
                  at: states.at_limit ?? 0,
                  within: states.within ?? 0,
                  none: states.no_limit ?? 0,
                })}
              </Text>
              <ul className="flex flex-col gap-1">
                {budgetRows
                  .filter((b) => budgetState(b) === "over")
                  .map((b) => (
                    <li key={b.id} className="flex items-center gap-2">
                      <LabelBadge
                        label={b.mode === "simulation" ? "simulated" : "actual"}
                      />
                      <Text size="small">
                        {t(`acControl.budgets.categories.${b.category}`, {
                          defaultValue: b.category,
                        })}
                        :{" "}
                        {formatMinor(b.spent_minor, b.currency, i18n.language)}{" "}
                        /{" "}
                        {formatMinor(b.limit_minor, b.currency, i18n.language)}
                      </Text>
                    </li>
                  ))}
              </ul>
            </QueryState>
          </Section>
        </>
      )}
      <Section title={t("acControl.overview.businessState")}>
        {ceo.isLoading ? (
          <Text size="small">{t("acControl.state.loading")}</Text>
        ) : ceo.data?.capability === "available" ? (
          <Text size="small">
            <Link
              className="text-ui-fg-interactive underline"
              to="/control-centre/wave-2/commerce-ceo"
            >
              {t("acControl.overview.businessStateOpen")}
            </Link>
          </Text>
        ) : (
          <Text size="small" className="text-ui-fg-subtle" role="status">
            {t("acControl.state.notAvailableYet")}
          </Text>
        )}
      </Section>
    </CcShell>
  )
}

export const config = defineRouteConfig({
  label: "acControl.sidebar",
  translationNs: "translation",
})

export default OverviewPage
