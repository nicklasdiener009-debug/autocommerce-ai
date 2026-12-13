import { Button, Input, Label, Text, toast } from "@medusajs/ui"
import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { acRequest } from "../../../lib/ac-api"
import {
  formatDateTime,
  formatMinor,
  labelOf,
  prettyJson,
} from "../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import { dayRange, normalizeRun, type RunView } from "../../../lib/ac-overview"
import { actions, GLOBAL_SCOPE, reads } from "../../../lib/ac-requests"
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

type Entry = {
  id: string
  order_id: string | null
  supplier_order_id: string | null
  kind: string
  amount_minor: number
  currency: string
  status: string
  source: string
  source_ref: string
  corrects_entry_id: string | null
  occurred_at: string
}

const KINDS = [
  "customer_capture_ref",
  "customer_refund_ref",
  "payment_fee",
  "supplier_cost",
  "supplier_shipping",
  "supplier_refund",
  "chargeback",
  "adjustment",
  "correction",
] as const
const STATUSES = ["estimated", "pending", "confirmed"] as const
/** Entry status to evidence label (2.5): confirmed is actual, the rest as stated. */
const STATUS_LABEL = {
  confirmed: "actual",
  estimated: "estimated",
  pending: "pending",
} as const

function DateField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (v: string) => void
}) {
  const id = useId()
  return (
    <span className="inline-flex flex-col gap-1">
      <Label htmlFor={id} size="small">
        {label}
      </Label>
      <Input
        id={id}
        type="date"
        size="small"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </span>
  )
}

function RunResult({ view }: { view: RunView }) {
  const { t, i18n } = useTranslation()
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-ui-border-base p-3">
      <Text size="small" weight="plus">
        {t("acControl.finance.run", {
          id: view.run.id,
          rule: view.run.rule_version ?? "",
        })}
      </Text>
      <pre
        tabIndex={0}
        aria-label={t("acControl.common.jsonAria")}
        className="txt-compact-xsmall max-h-40 overflow-auto focus-visible:shadow-borders-focus outline-none rounded-md bg-ui-bg-subtle p-2 font-mono"
      >
        {prettyJson(view.run.summary)}
      </pre>
      <Text size="small">
        {t("acControl.finance.discrepancies", {
          count: view.discrepancies.length,
        })}
      </Text>
      {view.discrepancies.length > 0 && (
        <DataTable
          caption={t("acControl.finance.discrepancies", {
            count: view.discrepancies.length,
          })}
          rows={view.discrepancies}
          rowKey={(d) => d.id}
          columns={[
            {
              key: "code",
              header: t("acControl.finance.code"),
              cell: (d) => <span>{d.code}</span>,
            },
            {
              key: "order",
              header: t("acControl.supplierOrders.order"),
              cell: (d) => (
                <span className="font-mono txt-compact-xsmall">
                  {d.order_id ?? "—"}
                </span>
              ),
            },
            {
              key: "expected",
              header: t("acControl.finance.expected"),
              cell: (d) => (
                <span>
                  {formatMinor(
                    d.expected_minor ?? null,
                    d.currency ?? null,
                    i18n.language
                  )}
                </span>
              ),
            },
            {
              key: "actual",
              header: t("acControl.finance.actual"),
              cell: (d) => (
                <span>
                  {formatMinor(
                    d.actual_minor ?? null,
                    d.currency ?? null,
                    i18n.language
                  )}
                </span>
              ),
            },
          ]}
        />
      )}
    </div>
  )
}

const FinancePage = () => {
  const { t, i18n } = useTranslation()
  const runIdField = useId()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [kind, setKind] = useState<(typeof KINDS)[number] | "">("")
  const [status, setStatus] = useState<(typeof STATUSES)[number] | "">("")
  const [fromDay, setFromDay] = useState("")
  const [toDay, setToDay] = useState("")
  const [runId, setRunId] = useState("")
  const [lookup, setLookup] = useState<string | null>(null)
  const [lastRun, setLastRun] = useState<RunView | null>(null)
  const [exporting, setExporting] = useState(false)
  const range = dayRange(fromDay, toDay)
  const entries = useAcQuery<{ entries: Entry[]; count: number }>(
    storeId
      ? reads.ledgerEntries(storeId, {
          kind: kind || undefined,
          status: status || undefined,
          from: range?.from,
          to: range?.to,
          limit: 100,
        })
      : null
  )
  const run = useAcQuery<unknown>(
    storeId && lookup ? reads.reconciliationRun(storeId, lookup) : null
  )
  const runView = normalizeRun(run.data)
  const rows = entries.data?.entries ?? []

  const exportCsv = async () => {
    if (!storeId) return
    setExporting(true)
    const r = await acRequest<string>(reads.ledgerCsv(storeId, range ?? {}))
    setExporting(false)
    if (!r.ok) {
      toast.error(
        t("acControl.confirm.failed", {
          status: r.status,
          code: r.code,
          message: r.message,
        })
      )
      return
    }
    const url = URL.createObjectURL(
      new Blob([r.data], { type: "text/csv;charset=utf-8" })
    )
    const a = document.createElement("a")
    a.href = url
    a.download = `ledger-entries-${storeId}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <CcShell page="finance">
      {!storeId ? (
        <NeedStore />
      ) : (
        <>
          <Section title={t("acControl.finance.period")}>
            <div className="flex flex-wrap items-end gap-3">
              <DateField
                label={t("acControl.finance.from")}
                value={fromDay}
                onChange={setFromDay}
              />
              <DateField
                label={t("acControl.finance.to")}
                value={toDay}
                onChange={setToDay}
              />
              <Button
                size="small"
                variant="secondary"
                onClick={exportCsv}
                isLoading={exporting}
              >
                {t("acControl.finance.export")}
              </Button>
              <ConfirmButton
                label={t("acControl.finance.runReconciliation")}
                request={
                  range
                    ? actions.runReconciliation(storeId, range.from, range.to)
                    : null
                }
                disabledReason={t("acControl.finance.periodNeeded")}
                onDone={(d) => setLastRun(normalizeRun(d) ?? null)}
              />
            </div>
            <Text size="xsmall" className="text-ui-fg-subtle">
              {t("acControl.finance.note")}
            </Text>
            {lastRun && <RunResult view={lastRun} />}
          </Section>
          <Section title={t("acControl.finance.runs")}>
            <Text size="xsmall" className="text-ui-fg-subtle">
              {t("acControl.finance.runsNote")}
            </Text>
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                setLookup(/^[A-Za-z0-9_-]{1,128}$/.test(runId) ? runId : null)
              }}
            >
              <span className="inline-flex flex-col gap-1">
                <Label htmlFor={runIdField} size="small">
                  {t("acControl.finance.runId")}
                </Label>
                <Input
                  id={runIdField}
                  size="small"
                  value={runId}
                  onChange={(e) => setRunId(e.target.value.trim())}
                />
              </span>
              <Button size="small" variant="secondary" type="submit">
                {t("acControl.finance.open")}
              </Button>
            </form>
            {lookup && (
              <QueryState query={run}>
                {runView ? <RunResult view={runView} /> : null}
              </QueryState>
            )}
          </Section>
          <Section
            title={t("acControl.finance.entries", {
              count: entries.data?.count ?? 0,
            })}
            actions={
              <div className="flex flex-wrap gap-3">
                <LabeledSelect
                  label={t("acControl.finance.kind")}
                  value={kind}
                  options={KINDS}
                  onChange={setKind}
                  includeEmpty={t("acControl.filters.all")}
                />
                <LabeledSelect
                  label={t("acControl.filters.status")}
                  value={status}
                  options={STATUSES}
                  onChange={setStatus}
                  includeEmpty={t("acControl.filters.all")}
                />
              </div>
            }
          >
            <QueryState query={entries} empty={rows.length === 0}>
              <DataTable
                caption={t("acControl.finance.entries", { count: rows.length })}
                rows={rows}
                rowKey={(r) => r.id}
                columns={[
                  {
                    key: "at",
                    header: t("acControl.finance.occurred"),
                    cell: (r) => (
                      <span>
                        {formatDateTime(r.occurred_at, i18n.language)}
                      </span>
                    ),
                  },
                  {
                    key: "kind",
                    header: t("acControl.finance.kind"),
                    cell: (r) => <span>{r.kind}</span>,
                  },
                  {
                    key: "amount",
                    header: t("acControl.approvals.amount"),
                    cell: (r) => (
                      <span className="tabular-nums">
                        {formatMinor(r.amount_minor, r.currency, i18n.language)}
                      </span>
                    ),
                  },
                  {
                    key: "label",
                    header: t("acControl.common.label"),
                    cell: (r) => (
                      <LabelBadge
                        label={labelOf(
                          r,
                          STATUS_LABEL[r.status as keyof typeof STATUS_LABEL] ??
                            "unknown"
                        )}
                      />
                    ),
                  },
                  {
                    key: "source",
                    header: t("acControl.finance.source"),
                    cell: (r) => <span>{r.source}</span>,
                  },
                  {
                    key: "ref",
                    header: t("acControl.finance.ref"),
                    cell: (r) => (
                      <span className="font-mono txt-compact-xsmall">
                        {r.order_id ?? r.supplier_order_id ?? r.source_ref}
                      </span>
                    ),
                  },
                ]}
              />
            </QueryState>
            <Text size="xsmall" className="text-ui-fg-subtle">
              {t("acControl.finance.notAccounting")}
            </Text>
          </Section>
        </>
      )}
    </CcShell>
  )
}

export default FinancePage
