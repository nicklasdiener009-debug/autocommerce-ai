import { Input, Label, Text } from "@medusajs/ui"
import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  chargebackFlags,
  euroToMinor,
  euroToMinorOrZero,
  minorNumber,
  newRefundKey,
  normalizeRefundSplit,
  normalizeReport,
  refundErrorKey,
} from "../../../lib/ac-chargebacks"
import { formatMinor } from "../../../lib/ac-format"
import { normalizeRun } from "../../../lib/ac-overview"
import {
  actions,
  GLOBAL_SCOPE,
  MEASUREMENT_MARKETS,
  MEASUREMENT_NOTE_CODES,
  type MeasurementMarket,
  type MeasurementNoteCode,
} from "../../../lib/ac-requests"
import { useStoreScope } from "../../../lib/ac-hooks"
import {
  CcShell,
  ConfirmButton,
  DataTable,
  LabeledSelect,
  NeedStore,
  Section,
} from "../components/ac-ui"

const DAY = /^\d{4}-\d{2}-\d{2}$/
const ID = /^[A-Za-z0-9_-]{1,128}$/

function Field({
  label,
  value,
  onChange,
  type = "text",
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
}) {
  const id = useId()
  return (
    <span className="inline-flex flex-col gap-1">
      <Label htmlFor={id} size="small">
        {label}
      </Label>
      <Input
        id={id}
        type={type}
        size="small"
        value={value}
        onChange={(e) => onChange(e.target.value.trim())}
      />
    </span>
  )
}

function Money({ minor }: { minor: string | null }) {
  const { t, i18n } = useTranslation()
  if (minor === null)
    return <span>{t("acControl.chargebacks.notReadable")}</span>
  return (
    <span className="tabular-nums">
      {formatMinor(minorNumber(minor), "eur", i18n.language)}
    </span>
  )
}

const ChargebacksPage = () => {
  const { t } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [market, setMarket] = useState<MeasurementMarket | "">("nl")
  const [fromDay, setFromDay] = useState("")
  const [toDay, setToDay] = useState("")
  const [report, setReport] = useState<ReturnType<typeof normalizeReport>>()
  const [flagsRun, setFlagsRun] = useState<ReturnType<typeof normalizeRun>>()
  const [orderId, setOrderIdRaw] = useState("")
  const [gross, setGrossRaw] = useState("")
  const [previous, setPreviousRaw] = useState("")
  const [note, setNoteRaw] = useState<MeasurementNoteCode | "">("invoice")
  const [split, setSplit] = useState<ReturnType<typeof normalizeRefundSplit>>()
  // One idempotency key per submit: kept while the form is unchanged (a
  // retry reuses it), renewed when any field changes or after a success.
  const [refundKey, setRefundKey] = useState(() => newRefundKey())
  const changed =
    <V,>(set: (v: V) => void) =>
    (v: V) => {
      set(v)
      setRefundKey(newRefundKey())
      // A new attempt: an older split result would read as this one's.
      setSplit(undefined)
    }
  const setOrderId = changed(setOrderIdRaw)
  const setGross = changed(setGrossRaw)
  const setPrevious = changed(setPreviousRaw)
  const setNote = changed(setNoteRaw)

  const periodOk =
    DAY.test(fromDay) && DAY.test(toDay) && fromDay <= toDay && market !== ""
  const grossMinor = euroToMinor(gross)
  // Optional: empty sends no precondition; otherwise it must be an amount (0 allowed).
  const previousMinor = previous === "" ? null : euroToMinorOrZero(previous)
  const refundOk =
    ID.test(orderId) &&
    grossMinor !== null &&
    note !== "" &&
    (previous === "" || previousMinor !== null)
  const flags = flagsRun ? chargebackFlags(flagsRun.discrepancies) : []

  return (
    <CcShell page="chargebacks">
      {!storeId ? (
        <NeedStore />
      ) : (
        <>
          <Section title={t("acControl.chargebacks.report")}>
            <div className="flex flex-wrap items-end gap-3">
              <LabeledSelect
                label={t("acControl.chargebacks.market")}
                value={market}
                options={MEASUREMENT_MARKETS}
                onChange={setMarket}
              />
              <Field
                label={t("acControl.chargebacks.from")}
                type="date"
                value={fromDay}
                onChange={setFromDay}
              />
              <Field
                label={t("acControl.chargebacks.to")}
                type="date"
                value={toDay}
                onChange={setToDay}
              />
              <ConfirmButton
                label={t("acControl.chargebacks.generate")}
                request={
                  periodOk && market
                    ? actions.generateReport(storeId, market, fromDay, toDay)
                    : null
                }
                disabledReason={t("acControl.chargebacks.periodNeeded")}
                onDone={(d) => setReport(normalizeReport(d))}
              />
            </div>
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.chargebacks.note")}{" "}
              {t("acControl.chargebacks.cohortNote")}
            </Text>
            {report && (
              <div className="flex flex-col gap-3">
                <Text size="small" weight="plus">
                  {t("acControl.chargebacks.reportId", {
                    id: report.id,
                    rule: report.rule_version ?? "",
                  })}
                </Text>
                {report.chargebacks && report.store_totals ? (
                  <DataTable
                    caption={t("acControl.chargebacks.line")}
                    rows={[
                      {
                        k: "orders",
                        label: t("acControl.chargebacks.orders"),
                        value: String(
                          report.chargebacks.orders_with_chargebacks
                        ),
                        money: false,
                      },
                      {
                        k: "cb",
                        label: t("acControl.chargebacks.chargebacks"),
                        value: report.chargebacks.chargebacks_minor,
                        money: true,
                      },
                      {
                        k: "rev",
                        label: t("acControl.chargebacks.reversals"),
                        value: report.chargebacks.reversals_minor,
                        money: true,
                      },
                      {
                        k: "net",
                        label: t("acControl.chargebacks.net"),
                        value: report.chargebacks.net_minor,
                        money: true,
                      },
                      {
                        k: "revenue",
                        label: t("acControl.chargebacks.revenue"),
                        value: report.store_totals.revenue,
                        money: true,
                      },
                      {
                        k: "gross",
                        label: t("acControl.chargebacks.ordersGross"),
                        value: report.store_totals.orders_gross_minor,
                        money: true,
                      },
                      {
                        k: "after",
                        label: t("acControl.chargebacks.afterChargebacks"),
                        value:
                          report.store_totals
                            .orders_gross_after_chargebacks_minor,
                        money: true,
                      },
                      {
                        k: "unconf",
                        label: t("acControl.chargebacks.unconfirmed"),
                        value: String(report.chargebacks.unconfirmed_entries),
                        money: false,
                      },
                      {
                        k: "other",
                        label: t("acControl.chargebacks.otherCurrency"),
                        value: String(
                          report.chargebacks.other_currency_entries
                        ),
                        money: false,
                      },
                    ]}
                    rowKey={(r) => r.k}
                    columns={[
                      {
                        key: "label",
                        header: t("acControl.chargebacks.item"),
                        cell: (r) => <span>{r.label}</span>,
                      },
                      {
                        key: "value",
                        header: t("acControl.chargebacks.value"),
                        cell: (r) =>
                          r.money ? (
                            <Money minor={r.value} />
                          ) : (
                            <span className="tabular-nums">{r.value}</span>
                          ),
                      },
                    ]}
                  />
                ) : (
                  <Text size="small">
                    {t("acControl.chargebacks.unreadable")}
                  </Text>
                )}
                {report.store_totals?.flags.includes(
                  "chargebacks_exceed_orders_gross"
                ) && (
                  <Text size="small" weight="plus" role="alert">
                    {t("acControl.chargebacks.exceedsGross")}
                  </Text>
                )}
              </div>
            )}
          </Section>

          <Section title={t("acControl.chargebacks.providers")}>
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.chargebacks.providersNote")}
            </Text>
            {!report ? (
              <Text size="small">{t("acControl.chargebacks.noReport")}</Text>
            ) : (
              <>
                <Text size="small" weight="plus">
                  {t("acControl.chargebacks.uncounted", {
                    count: report.uncounted.length,
                  })}
                </Text>
                {report.unreadable_capture_orders > 0 && (
                  <Text size="small" weight="plus" role="alert">
                    {t("acControl.chargebacks.unreadableCaptures", {
                      count: report.unreadable_capture_orders,
                    })}
                  </Text>
                )}
                {report.uncounted.length > 0 && (
                  <DataTable
                    caption={t("acControl.chargebacks.uncounted", {
                      count: report.uncounted.length,
                    })}
                    rows={report.uncounted}
                    rowKey={(r) => r.provider_id}
                    columns={[
                      {
                        key: "p",
                        header: t("acControl.chargebacks.provider"),
                        cell: (r) => (
                          <span className="font-mono txt-compact-xsmall">
                            {r.provider_id}
                          </span>
                        ),
                      },
                      {
                        key: "n",
                        header: t("acControl.chargebacks.uncountedOrders"),
                        cell: (r) => (
                          <span className="tabular-nums">
                            {r.uncounted_orders}
                          </span>
                        ),
                      },
                    ]}
                  />
                )}
                <DataTable
                  caption={t("acControl.chargebacks.counted")}
                  rows={report.counted}
                  rowKey={(r) => r.provider_id}
                  columns={[
                    {
                      key: "p",
                      header: t("acControl.chargebacks.provider"),
                      cell: (r) => (
                        <span>
                          {r.label} ({r.provider_id})
                        </span>
                      ),
                    },
                    {
                      key: "n",
                      header: t("acControl.chargebacks.paidOrders"),
                      cell: (r) => (
                        <span className="tabular-nums">{r.paid_orders}</span>
                      ),
                    },
                    {
                      key: "c",
                      header: t("acControl.chargebacks.captured"),
                      cell: (r) => <Money minor={r.captured_minor} />,
                    },
                  ]}
                />
              </>
            )}
          </Section>

          <Section title={t("acControl.chargebacks.flags")}>
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.chargebacks.flagsNote")}
            </Text>
            <ConfirmButton
              label={t("acControl.finance.runReconciliation")}
              request={
                DAY.test(fromDay) && DAY.test(toDay) && fromDay <= toDay
                  ? actions.runReconciliation(
                      storeId,
                      `${fromDay}T00:00:00.000Z`,
                      new Date(
                        Date.parse(`${toDay}T00:00:00.000Z`) + 86_400_000
                      ).toISOString()
                    )
                  : null
              }
              disabledReason={t("acControl.chargebacks.periodNeeded")}
              onDone={(d) => setFlagsRun(normalizeRun(d))}
            />
            {flagsRun && (
              <>
                <Text size="small" weight="plus">
                  {t("acControl.chargebacks.flagCount", {
                    count: flags.length,
                  })}
                </Text>
                {flags.length > 0 && (
                  <DataTable
                    caption={t("acControl.chargebacks.flags")}
                    rows={flags}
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
                    ]}
                  />
                )}
              </>
            )}
          </Section>

          <Section title={t("acControl.chargebacks.refund")}>
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.chargebacks.refundNote")}
            </Text>
            <div className="flex flex-wrap items-end gap-3">
              <Field
                label={t("acControl.chargebacks.orderId")}
                value={orderId}
                onChange={setOrderId}
              />
              <Field
                label={t("acControl.chargebacks.gross")}
                value={gross}
                onChange={setGross}
              />
              <Field
                label={t("acControl.chargebacks.previous")}
                value={previous}
                onChange={setPrevious}
              />
              <LabeledSelect
                label={t("acControl.chargebacks.sourceNote")}
                value={note}
                options={MEASUREMENT_NOTE_CODES}
                onChange={setNote}
              />
              <ConfirmButton
                label={t("acControl.chargebacks.record")}
                request={
                  refundOk && grossMinor && note
                    ? actions.refundSplit(
                        storeId,
                        orderId,
                        grossMinor,
                        note,
                        refundKey,
                        previousMinor
                      )
                    : null
                }
                disabledReason={t("acControl.chargebacks.refundNeeded")}
                errorText={(code) => {
                  const key = refundErrorKey(code)
                  return key ? t(key) : undefined
                }}
                onDone={(d) => {
                  const v = normalizeRefundSplit(d)
                  setSplit(v)
                  // The recorded total is what the next submit expects.
                  if (v) {
                    setPreviousRaw(
                      (Number(v.gross_refund_minor) / 100).toFixed(2)
                    )
                    setRefundKey(newRefundKey())
                  }
                }}
              />
            </div>
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.chargebacks.previousNote")}
            </Text>
            {split?.replayed && (
              <Text size="small">{t("acControl.chargebacks.replayed")}</Text>
            )}
            {split && split.lines.length > 0 && (
              <DataTable
                caption={t("acControl.chargebacks.splitResult", {
                  rule: split.rule,
                })}
                rows={split.lines}
                rowKey={(l) => l.line_id}
                columns={[
                  {
                    key: "line",
                    header: t("acControl.chargebacks.orderLine"),
                    cell: (l) => (
                      <span className="font-mono txt-compact-xsmall">
                        {l.line_id}
                      </span>
                    ),
                  },
                  {
                    key: "gross",
                    header: t("acControl.chargebacks.grossShare"),
                    cell: (l) => <Money minor={l.gross_minor} />,
                  },
                  {
                    key: "excl",
                    header: t("acControl.chargebacks.exclVat"),
                    cell: (l) => <Money minor={l.excl_vat_minor} />,
                  },
                  {
                    key: "vat",
                    header: t("acControl.chargebacks.vat"),
                    cell: (l) => <Money minor={l.vat_minor} />,
                  },
                ]}
              />
            )}
          </Section>
        </>
      )}
    </CcShell>
  )
}

export default ChargebacksPage
