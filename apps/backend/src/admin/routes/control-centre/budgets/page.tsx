import { Badge, Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime, formatMinor } from "../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import {
  budgetRemaining,
  budgetState,
  type BudgetLike,
} from "../../../lib/ac-overview"
import { actions, reads } from "../../../lib/ac-requests"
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

type Budget = BudgetLike & {
  period: string
  period_start: string
  limit_version: number | null
  window_start: string
}
type Reservation = {
  id: string
  account_id: string
  amount_minor: number
  currency: string
  state: string
  action: string
  store_id: string | null
  created_at: string
  overrun_at: string | null
}

const MODES = ["real", "simulation"] as const
const STATES = [
  "reserved",
  "committed",
  "confirmed",
  "released",
  "uncertain",
] as const
const SETTLEABLE = new Set(["uncertain", "committed"])

const BudgetsPage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const [mode, setMode] = useState<(typeof MODES)[number] | "">("")
  const [state, setState] = useState<(typeof STATES)[number] | "">("")
  const [overrunOnly, setOverrunOnly] = useState(false)
  const budgets = useAcQuery<{ budgets: Budget[] }>(
    store ? reads.budgets(store, { mode: mode || undefined }) : null
  )
  const reservations = useAcQuery<{ reservations: Reservation[] }>(
    store
      ? reads.reservations(store, {
          state: state || undefined,
          overrun: overrunOnly ? true : undefined,
        })
      : null
  )
  const brows = budgets.data?.budgets ?? []
  const rrows = reservations.data?.reservations ?? []
  const money = (v: number | null, c: string) =>
    formatMinor(v, c, i18n.language)
  return (
    <CcShell page="budgets" allowGlobal>
      {!store ? (
        <NeedStore />
      ) : (
        <>
          <Section
            title={t("acControl.budgets.accounts")}
            actions={
              <LabeledSelect
                label={t("acControl.budgets.mode")}
                value={mode}
                options={MODES}
                onChange={setMode}
                includeEmpty={t("acControl.filters.all")}
              />
            }
          >
            <QueryState query={budgets} empty={brows.length === 0}>
              <DataTable
                caption={t("acControl.budgets.accounts")}
                rows={brows}
                rowKey={(b) => b.id}
                columns={[
                  {
                    key: "category",
                    header: t("acControl.budgets.category"),
                    cell: (b) => (
                      <span>
                        {t(`acControl.budgets.categories.${b.category}`, {
                          defaultValue: b.category,
                        })}
                      </span>
                    ),
                  },
                  {
                    key: "mode",
                    header: t("acControl.budgets.mode"),
                    cell: (b) => (
                      <LabelBadge
                        label={b.mode === "simulation" ? "simulated" : "actual"}
                      />
                    ),
                  },
                  {
                    key: "scope",
                    header: t("acControl.budgets.scope"),
                    cell: (b) => (
                      <span className="font-mono txt-compact-xsmall">
                        {b.store_id ?? t("acControl.store.global")}
                      </span>
                    ),
                  },
                  {
                    key: "period",
                    header: t("acControl.budgets.period"),
                    cell: (b) => (
                      <span>
                        {b.period} ·{" "}
                        {formatDateTime(b.window_start, i18n.language)}
                      </span>
                    ),
                  },
                  {
                    key: "limit",
                    header: t("acControl.budgets.limit"),
                    cell: (b) => (
                      <span>
                        {b.limit_minor === null
                          ? t("acControl.budgets.noLimit")
                          : money(b.limit_minor, b.currency)}
                      </span>
                    ),
                  },
                  {
                    key: "spent",
                    header: t("acControl.budgets.spent"),
                    cell: (b) => (
                      <span>{money(b.spent_minor, b.currency)}</span>
                    ),
                  },
                  {
                    key: "remaining",
                    header: t("acControl.budgets.remaining"),
                    cell: (b) => (
                      <span>{money(budgetRemaining(b), b.currency)}</span>
                    ),
                  },
                  {
                    key: "state",
                    header: t("acControl.budgets.state"),
                    cell: (b) => {
                      const s = budgetState(b)
                      return (
                        <Badge
                          size="2xsmall"
                          color={
                            s === "over"
                              ? "red"
                              : s === "at_limit"
                                ? "orange"
                                : s === "no_limit"
                                  ? "grey"
                                  : "green"
                          }
                        >
                          {t(`acControl.budgets.states.${s}`)}
                        </Badge>
                      )
                    },
                  },
                ]}
              />
            </QueryState>
          </Section>
          <Section
            title={t("acControl.budgets.reservations")}
            actions={
              <div className="flex flex-wrap items-center gap-3">
                <LabeledSelect
                  label={t("acControl.filters.status")}
                  value={state}
                  options={STATES}
                  onChange={setState}
                  includeEmpty={t("acControl.filters.all")}
                />
                <label className="txt-compact-small inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={overrunOnly}
                    onChange={(e) => setOverrunOnly(e.target.checked)}
                  />
                  {t("acControl.budgets.overrunOnly")}
                </label>
              </div>
            }
          >
            <Text size="xsmall" className="text-ui-fg-subtle">
              {t("acControl.budgets.settleNote")}
            </Text>
            <QueryState query={reservations} empty={rrows.length === 0}>
              <DataTable
                caption={t("acControl.budgets.reservations")}
                rows={rrows}
                rowKey={(r) => r.id}
                columns={[
                  {
                    key: "action",
                    header: t("acControl.budgets.action"),
                    cell: (r) => <span>{r.action}</span>,
                  },
                  {
                    key: "amount",
                    header: t("acControl.approvals.amount"),
                    cell: (r) => (
                      <span>{money(r.amount_minor, r.currency)}</span>
                    ),
                  },
                  {
                    key: "state",
                    header: t("acControl.filters.status"),
                    cell: (r) => <span>{r.state}</span>,
                  },
                  {
                    key: "overrun",
                    header: t("acControl.budgets.overrun"),
                    cell: (r) =>
                      r.overrun_at ? (
                        <Badge size="2xsmall" color="red">
                          {formatDateTime(r.overrun_at, i18n.language)}
                        </Badge>
                      ) : (
                        <span>—</span>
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
                      SETTLEABLE.has(r.state) ? (
                        <div className="flex flex-wrap gap-2">
                          <ConfirmButton
                            label={t("acControl.budgets.confirmSpend")}
                            request={actions.resolveReservation(
                              r.store_id ?? "global",
                              r.id,
                              "confirmed"
                            )}
                          />
                          <ConfirmButton
                            danger
                            label={t("acControl.budgets.release")}
                            request={actions.resolveReservation(
                              r.store_id ?? "global",
                              r.id,
                              "released"
                            )}
                          />
                        </div>
                      ) : (
                        <span>—</span>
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

export default BudgetsPage
