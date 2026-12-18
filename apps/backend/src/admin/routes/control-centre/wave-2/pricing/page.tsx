import { Badge, Input, Label, Text } from "@medusajs/ui"
import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime, formatMinor } from "../../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../../lib/ac-hooks"
import {
  approvalIdOrNull,
  canDecide,
  formatBp,
  headHistoryIds,
  pricingErrorKey,
} from "../../../../lib/ac-pricing"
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

const PROPOSAL_STATUSES = [
  "proposed",
  "applying",
  "applied",
  "rejected",
  "stale",
] as const
const ALERT_STATUSES = ["open", "resolved"] as const

type Preview = {
  old_minor: number
  new_minor: number
  old_margin_bp: number | null
  new_margin_bp: number | null
  min_margin_bp: number
  reason_codes?: string[]
}
type Proposal = {
  id: string
  variant_id: string
  currency: string
  current_minor: number
  proposed_minor: number
  source: string
  reason_code: string
  status: string
  preview: Preview
  created_at: string
}
type HistoryEntry = {
  id: string
  variant_id: string
  region_id: string | null
  currency: string
  old_minor: number
  new_minor: number
  applied_by: string
  applied_at: string
  verification: string
}
type Alert = {
  id: string
  variant_id: string
  kind: string
  severity: string
  status: string
  first_seen_at: string
  last_seen_at: string
  resolved_at: string | null
  acknowledged_by: string | null
  acknowledged_at: string | null
}
type CostProfile = {
  id: string
  market: string
  currency: string
  rule_set: {
    min_contribution_margin_bp: number
    max_change_bp: number
    min_hours_between_changes: number
  }
  components: Record<string, unknown>
  entered_by: string
  entered_at: string
}

const Mono = ({ children }: { children: string }) => (
  <span className="font-mono txt-compact-xsmall">{children}</span>
)

const PricingPage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [status, setStatus] = useState<(typeof PROPOSAL_STATUSES)[number] | "">(
    ""
  )
  const [alertStatus, setAlertStatus] = useState<
    (typeof ALERT_STATUSES)[number] | ""
  >("open")
  const [approvalRaw, setApprovalRaw] = useState("")
  const approvalId = approvalIdOrNull(approvalRaw)
  const approvalFieldId = useId()

  const proposals = useAcQuery<{ proposals: Proposal[] }>(
    storeId
      ? reads.pricingProposals(storeId, {
          status: status || undefined,
          limit: 100,
        })
      : null,
    { refetchMs: 60_000 }
  )
  const history = useAcQuery<{ history: HistoryEntry[] }>(
    storeId ? reads.pricingHistory(storeId, { limit: 100 }) : null
  )
  const alerts = useAcQuery<{ alerts: Alert[] }>(
    storeId
      ? reads.pricingAlerts(storeId, {
          status: alertStatus || undefined,
          limit: 100,
        })
      : null,
    { refetchMs: 60_000 }
  )
  const profiles = useAcQuery<{ cost_profiles: CostProfile[] }>(
    storeId ? reads.pricingCostProfiles(storeId) : null
  )

  const errorText = (code: string | undefined) => {
    const key = pricingErrorKey(code)
    return key ? t(key) : undefined
  }
  const money = (minor: number | null, currency: string) =>
    formatMinor(minor, currency, i18n.language)
  const date = (v: string | null) =>
    formatDateTime(v ?? undefined, i18n.language)

  const proposalRows = proposals.data?.proposals ?? []
  const historyRows = history.data?.history ?? []
  const heads = headHistoryIds(historyRows)
  const alertRows = alerts.data?.alerts ?? []
  const profileRows = profiles.data?.cost_profiles ?? []

  return (
    <CcShell page="pricing">
      {!storeId ? (
        <NeedStore />
      ) : (
        <>
          <Section
            title={t("acControl.pricing.proposals", {
              count: proposalRows.length,
            })}
            actions={
              <LabeledSelect
                label={t("acControl.filters.status")}
                value={status}
                options={PROPOSAL_STATUSES}
                onChange={setStatus}
                includeEmpty={t("acControl.filters.all")}
              />
            }
          >
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.pricing.estimatedNote")}
            </Text>
            <div className="flex flex-col gap-1">
              <Label htmlFor={approvalFieldId} size="small">
                {t("acControl.pricing.approvalId")}
              </Label>
              <Input
                id={approvalFieldId}
                size="small"
                className="max-w-xs"
                value={approvalRaw}
                onChange={(e) => setApprovalRaw(e.target.value)}
                aria-invalid={approvalId === undefined}
              />
              <Text
                size="xsmall"
                className={
                  approvalId === undefined
                    ? "text-ui-fg-error"
                    : "text-ui-fg-muted"
                }
                role={approvalId === undefined ? "alert" : undefined}
              >
                {approvalId === undefined
                  ? t("acControl.pricing.approvalBad")
                  : t("acControl.pricing.approvalHint")}
              </Text>
            </div>
            <QueryState query={proposals} empty={proposalRows.length === 0}>
              <DataTable
                caption={t("acControl.pages.pricing")}
                rows={proposalRows}
                rowKey={(r) => r.id}
                columns={[
                  {
                    key: "id",
                    header: t("acControl.common.id"),
                    cell: (r) => <Mono>{r.id}</Mono>,
                  },
                  {
                    key: "variant",
                    header: t("acControl.pricing.variant"),
                    cell: (r) => <Mono>{r.variant_id}</Mono>,
                  },
                  {
                    key: "old",
                    header: t("acControl.pricing.oldPrice"),
                    cell: (r) => (
                      <span className="tabular-nums">
                        {money(r.current_minor, r.currency)}
                      </span>
                    ),
                  },
                  {
                    key: "new",
                    header: t("acControl.pricing.newPrice"),
                    cell: (r) => (
                      <span className="tabular-nums">
                        {money(r.proposed_minor, r.currency)}
                      </span>
                    ),
                  },
                  {
                    key: "margin",
                    header: t("acControl.pricing.marginNew"),
                    cell: (r) => (
                      <span className="tabular-nums">
                        {formatBp(r.preview?.old_margin_bp)} →{" "}
                        {formatBp(r.preview?.new_margin_bp)}
                        <br />
                        <span className="text-ui-fg-muted">
                          {t("acControl.pricing.minMargin")}:{" "}
                          {formatBp(r.preview?.min_margin_bp)}
                        </span>
                      </span>
                    ),
                  },
                  {
                    key: "reason",
                    header: t("acControl.pricing.reason"),
                    cell: (r) => (
                      <span>
                        {r.reason_code} <Badge size="2xsmall">{r.source}</Badge>
                      </span>
                    ),
                  },
                  {
                    key: "status",
                    header: t("acControl.filters.status"),
                    cell: (r) => (
                      <Badge
                        size="2xsmall"
                        color={
                          r.status === "proposed"
                            ? "orange"
                            : r.status === "applied"
                              ? "green"
                              : "grey"
                        }
                      >
                        {r.status}
                      </Badge>
                    ),
                  },
                  {
                    key: "created",
                    header: t("acControl.pricing.created"),
                    cell: (r) => <span>{date(r.created_at)}</span>,
                  },
                  {
                    key: "actions",
                    header: t("acControl.common.actions"),
                    cell: (r) =>
                      canDecide(r) ? (
                        <span className="flex flex-wrap gap-2">
                          <ConfirmButton
                            label={t("acControl.pricing.apply")}
                            request={
                              approvalId === undefined
                                ? null
                                : actions.applyPriceProposal(
                                    storeId,
                                    r.id,
                                    approvalId
                                  )
                            }
                            errorText={errorText}
                          />
                          <ConfirmButton
                            label={t("acControl.pricing.reject")}
                            danger
                            request={actions.rejectPriceProposal(storeId, r.id)}
                            errorText={errorText}
                          />
                        </span>
                      ) : (
                        <Text size="xsmall" className="text-ui-fg-muted">
                          {t("acControl.pricing.notOpen")}
                        </Text>
                      ),
                  },
                ]}
              />
            </QueryState>
          </Section>

          <Section
            title={t("acControl.pricing.history", {
              count: historyRows.length,
            })}
          >
            <QueryState query={history} empty={historyRows.length === 0}>
              <DataTable
                caption={t("acControl.pricing.history", {
                  count: historyRows.length,
                })}
                rows={historyRows}
                rowKey={(r) => r.id}
                columns={[
                  {
                    key: "id",
                    header: t("acControl.common.id"),
                    cell: (r) => <Mono>{r.id}</Mono>,
                  },
                  {
                    key: "variant",
                    header: t("acControl.pricing.variant"),
                    cell: (r) => <Mono>{r.variant_id}</Mono>,
                  },
                  {
                    key: "old",
                    header: t("acControl.pricing.oldPrice"),
                    cell: (r) => <span>{money(r.old_minor, r.currency)}</span>,
                  },
                  {
                    key: "new",
                    header: t("acControl.pricing.newPrice"),
                    cell: (r) => <span>{money(r.new_minor, r.currency)}</span>,
                  },
                  {
                    key: "by",
                    header: t("acControl.pricing.appliedBy"),
                    cell: (r) => <Mono>{r.applied_by}</Mono>,
                  },
                  {
                    key: "at",
                    header: t("acControl.pricing.applied"),
                    cell: (r) => <span>{date(r.applied_at)}</span>,
                  },
                  {
                    key: "check",
                    header: t("acControl.pricing.verification"),
                    cell: (r) => (
                      <Badge
                        size="2xsmall"
                        color={r.verification === "verified" ? "green" : "red"}
                      >
                        {r.verification}
                      </Badge>
                    ),
                  },
                  {
                    key: "actions",
                    header: t("acControl.common.actions"),
                    cell: (r) => (
                      <ConfirmButton
                        label={t("acControl.pricing.rollback")}
                        request={actions.rollbackPrice(storeId, r.id)}
                        disabled={!heads.has(r.id)}
                        disabledReason={t("acControl.pricing.notHead")}
                        errorText={errorText}
                      />
                    ),
                  },
                ]}
              />
            </QueryState>
          </Section>

          <Section
            title={t("acControl.pricing.alerts", { count: alertRows.length })}
            actions={
              <LabeledSelect
                label={t("acControl.filters.status")}
                value={alertStatus}
                options={ALERT_STATUSES}
                onChange={setAlertStatus}
                includeEmpty={t("acControl.filters.all")}
              />
            }
          >
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.pricing.alertsNote")}
            </Text>
            <QueryState query={alerts} empty={alertRows.length === 0}>
              <DataTable
                caption={t("acControl.pricing.alerts", {
                  count: alertRows.length,
                })}
                rows={alertRows}
                rowKey={(r) => r.id}
                columns={[
                  {
                    key: "variant",
                    header: t("acControl.pricing.variant"),
                    cell: (r) => <Mono>{r.variant_id}</Mono>,
                  },
                  {
                    key: "kind",
                    header: t("acControl.pricing.kind"),
                    cell: (r) => <span>{r.kind}</span>,
                  },
                  {
                    key: "severity",
                    header: t("acControl.pricing.severity"),
                    cell: (r) => (
                      <Badge
                        size="2xsmall"
                        color={
                          r.severity === "high"
                            ? "red"
                            : r.severity === "medium"
                              ? "orange"
                              : "grey"
                        }
                      >
                        {r.severity}
                      </Badge>
                    ),
                  },
                  {
                    key: "status",
                    header: t("acControl.filters.status"),
                    cell: (r) => <span>{r.status}</span>,
                  },
                  {
                    key: "first",
                    header: t("acControl.pricing.firstSeen"),
                    cell: (r) => <span>{date(r.first_seen_at)}</span>,
                  },
                  {
                    key: "last",
                    header: t("acControl.pricing.lastSeen"),
                    cell: (r) => <span>{date(r.last_seen_at)}</span>,
                  },
                  {
                    key: "resolved",
                    header: t("acControl.pricing.resolvedAt"),
                    cell: (r) => <span>{date(r.resolved_at)}</span>,
                  },
                  {
                    key: "actions",
                    header: t("acControl.common.actions"),
                    cell: (r) =>
                      r.acknowledged_by ? (
                        <Text size="xsmall" className="text-ui-fg-muted">
                          {t("acControl.pricing.acknowledgedBy", {
                            actor: r.acknowledged_by,
                            at: date(r.acknowledged_at),
                          })}
                        </Text>
                      ) : (
                        <ConfirmButton
                          label={t("acControl.pricing.acknowledge")}
                          request={actions.acknowledgePriceAlert(storeId, r.id)}
                          errorText={errorText}
                        />
                      ),
                  },
                ]}
              />
            </QueryState>
          </Section>

          <Section
            title={t("acControl.pricing.costProfiles", {
              count: profileRows.length,
            })}
          >
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.pricing.profilesNote")}
            </Text>
            <QueryState query={profiles} empty={profileRows.length === 0}>
              <DataTable
                caption={t("acControl.pricing.costProfiles", {
                  count: profileRows.length,
                })}
                rows={profileRows}
                rowKey={(r) => r.id}
                columns={[
                  {
                    key: "id",
                    header: t("acControl.common.id"),
                    cell: (r) => <Mono>{r.id}</Mono>,
                  },
                  {
                    key: "market",
                    header: t("acControl.pricing.market"),
                    cell: (r) => (
                      <span>
                        {r.market} / {r.currency}
                      </span>
                    ),
                  },
                  {
                    key: "min",
                    header: t("acControl.pricing.minMarginRule"),
                    cell: (r) => (
                      <span>
                        {formatBp(r.rule_set?.min_contribution_margin_bp)}
                      </span>
                    ),
                  },
                  {
                    key: "max",
                    header: t("acControl.pricing.maxChange"),
                    cell: (r) => (
                      <span>{formatBp(r.rule_set?.max_change_bp)}</span>
                    ),
                  },
                  {
                    key: "hours",
                    header: t("acControl.pricing.minHours"),
                    cell: (r) => (
                      <span>
                        {r.rule_set?.min_hours_between_changes ?? "—"}
                      </span>
                    ),
                  },
                  {
                    key: "components",
                    header: t("acControl.pricing.components"),
                    cell: (r) => (
                      <span>{Object.keys(r.components ?? {}).join(", ")}</span>
                    ),
                  },
                  {
                    key: "by",
                    header: t("acControl.pricing.enteredBy"),
                    cell: (r) => <Mono>{r.entered_by}</Mono>,
                  },
                  {
                    key: "at",
                    header: t("acControl.pricing.enteredAt"),
                    cell: (r) => <span>{date(r.entered_at)}</span>,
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

export default PricingPage
