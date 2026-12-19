import { Container, Heading, Text } from "@medusajs/ui"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { formatMinor } from "../../../lib/ac-format"
import { useAcQuery } from "../../../lib/ac-hooks"
import {
  tileValue,
  storeNeedsAttention,
  type OverviewAnswer,
  salesCapNote,
  type OvTile,
} from "../../../lib/ac-overview"
import { reads } from "../../../lib/ac-requests"
import { QueryState } from "./ac-ui"

const SEVERITIES = ["critical", "high", "medium", "low"] as const

function Unavailable() {
  const { t } = useTranslation()
  return (
    <Text size="small" className="text-ui-fg-subtle" role="status">
      {t("acControl.overview.ownerOverview.unavailable")}
    </Text>
  )
}

function Box({
  title,
  to,
  alert,
  children,
}: {
  title: string
  to: string
  alert?: boolean
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div
      className={
        "flex flex-col gap-1 rounded-lg border p-3 " +
        (alert
          ? "border-ui-border-error bg-ui-bg-subtle"
          : "border-ui-border-base")
      }
    >
      <Text size="small" weight="plus">
        {title}
      </Text>
      {children}
      <Link
        to={to}
        className="text-ui-fg-interactive text-xs underline outline-none focus-visible:shadow-borders-focus"
      >
        {t("acControl.overview.ownerOverview.openDetails")}
      </Link>
    </div>
  )
}

/** Renders a tile's value, or the "unavailable" state; never a made-up 0. */
function WithTile<T>({
  tile,
  children,
}: {
  tile: OvTile<T>
  children: (v: T) => React.ReactNode
}) {
  const v = tileValue(tile)
  return v === undefined ? <Unavailable /> : <>{children(v)}</>
}

function StoreCard({ s }: { s: OverviewAnswer["stores"][number] }) {
  const { t, i18n } = useTranslation()
  const o = (k: string, v?: Record<string, unknown>) =>
    String(t(`acControl.overview.ownerOverview.${k}`, v as never))
  const money = (n: number) => formatMinor(n, s.currency, i18n.language)
  return (
    <Container
      className="flex flex-col gap-3 px-6 py-4"
      data-testid={`ov-store-${s.store_id}`}
    >
      <Heading level="h3">
        {s.store_id} · {s.market.toUpperCase()}
      </Heading>
      <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-3">
        <Box title={o("orders")} to="/control-centre/finance">
          <WithTile tile={s.sales}>
            {(v) => (
              <>
                <Text size="small">
                  {o("today")}: {v.today.orders} ·{" "}
                  {money(v.today.captured_minor)}
                </Text>
                <Text size="small">
                  {o("week")}: {v.last_7_days.orders} ·{" "}
                  {money(v.last_7_days.captured_minor)}
                </Text>
                {salesCapNote(v) && (
                  <Text size="xsmall" className="text-ui-fg-error">
                    {o(
                      salesCapNote(v) === "counts"
                        ? "salesCappedAmounts"
                        : "salesCapped"
                    )}
                  </Text>
                )}
                {v.last_7_days.unreadable_orders > 0 && (
                  <Text size="xsmall" className="text-ui-fg-subtle">
                    {o("salesUnreadable", {
                      count: v.last_7_days.unreadable_orders,
                    })}
                  </Text>
                )}
              </>
            )}
          </WithTile>
        </Box>
        <Box
          title={o("exceptionsBySeverity")}
          to="/control-centre/exceptions"
          alert={
            (tileValue(s.exceptions)?.critical ?? 0) +
              (tileValue(s.exceptions)?.high ?? 0) >
            0
          }
        >
          <WithTile tile={s.exceptions}>
            {(v) => (
              <Text size="small">
                {SEVERITIES.map(
                  (sev) => `${o(`sev.${sev}`)} ${v[sev] ?? 0}`
                ).join(" · ")}
              </Text>
            )}
          </WithTile>
        </Box>
        <Box
          title={o("approvalsPending")}
          to="/control-centre/approvals"
          alert={(tileValue(s.approvals)?.pending ?? 0) > 0}
        >
          <WithTile tile={s.approvals}>
            {(v) => (
              <Text size="xlarge" weight="plus">
                {v.pending}
              </Text>
            )}
          </WithTile>
        </Box>
        <Box
          title={o("supportTitle")}
          to="/control-centre/support"
          alert={(tileValue(s.support)?.escalated_now ?? 0) > 0}
        >
          <WithTile tile={s.support}>
            {(v) => (
              <>
                <Text size="small">
                  {o("supportEscalatedNow", { count: v.escalated_now })}
                </Text>
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {o("supportSplit", {
                    escalated: v.escalated_7d,
                    auto: v.auto_handled_7d,
                    total: v.cases_7d,
                  })}
                </Text>
              </>
            )}
          </WithTile>
        </Box>
        <Box title={o("supplierTitle")} to="/control-centre/supplier-orders">
          <WithTile tile={s.supplier_stock}>
            {(v) => (
              <>
                <Text size="small">
                  {o("supplierStock", { count: v.stock_stale })}
                </Text>
                <Text size="small">
                  {o("supplierCost", { count: v.cost_stale })}
                </Text>
              </>
            )}
          </WithTile>
        </Box>
      </div>
    </Container>
  )
}

/** One-screen owner overview: global alerts and pauses, then one card per store. */
export function OwnerOverview() {
  const { t } = useTranslation()
  const q = useAcQuery<{ overview: OverviewAnswer }>(reads.overview(), {
    refetchMs: 60_000,
  })
  const ov = q.data?.overview
  const o = (k: string, v?: Record<string, unknown>) =>
    String(t(`acControl.overview.ownerOverview.${k}`, v as never))
  return (
    <section
      aria-label={o("owner")}
      className="flex flex-col gap-3"
      data-testid="owner-overview"
    >
      <Heading level="h2">{o("owner")}</Heading>
      <Text size="xsmall" className="text-ui-fg-muted">
        {o("ownerNote")}
      </Text>
      <QueryState query={q} empty={false}>
        {ov && (
          <>
            <Container className="flex flex-col gap-1 px-6 py-4">
              <WithTile tile={ov.alerts}>
                {(a) => (
                  <Text
                    size="small"
                    weight="plus"
                    className={a.total > 0 ? "text-ui-fg-error" : undefined}
                    role={a.total > 0 ? "alert" : "status"}
                  >
                    {o("alertsBySeverity", { count: a.total })}
                    {Object.entries(a.by_severity)
                      .map(([k, n]) => ` · ${k} ${n}`)
                      .join("")}
                  </Text>
                )}
              </WithTile>
              <WithTile tile={ov.pauses}>
                {(p) => (
                  <Text
                    size="small"
                    className={p.global_paused ? "text-ui-fg-error" : undefined}
                  >
                    {o("pausesTitle")}:{" "}
                    {p.global_paused
                      ? t("acControl.overview.globalPaused")
                      : p.active.length === 0
                        ? o("pausesNone")
                        : p.active
                            .map((x) =>
                              x.target ? `${x.scope}:${x.target}` : x.scope
                            )
                            .join(", ")}{" "}
                    <Link
                      to="/control-centre/pauses"
                      className="text-ui-fg-interactive underline"
                    >
                      {o("openDetails")}
                    </Link>
                  </Text>
                )}
              </WithTile>
            </Container>
            {ov.stores_state === "unavailable" ? (
              <Unavailable />
            ) : ov.stores.length === 0 ? (
              <Text size="small" role="status">
                {o("noStores")}
              </Text>
            ) : (
              [...ov.stores]
                .sort(
                  (a, b) =>
                    Number(storeNeedsAttention(b)) -
                    Number(storeNeedsAttention(a))
                )
                .map((s) => <StoreCard key={s.store_id} s={s} />)
            )}
          </>
        )}
      </QueryState>
    </section>
  )
}
