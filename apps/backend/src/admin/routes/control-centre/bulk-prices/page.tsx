import { Badge, Button, Label, Text, Textarea } from "@medusajs/ui"
import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  bulkApplyRequest,
  bulkPreviewRequest,
  isBlocked,
  statusColor,
  statusKey,
  type BulkPreview,
  type BulkRow,
} from "../../../lib/ac-bulk-prices"
import { bpToPercent, formatMinor } from "../../../lib/ac-format"
import { useAcAction, useStoreScope } from "../../../lib/ac-hooks"
import { GLOBAL_SCOPE } from "../../../lib/ac-requests"
import { CcShell, ConfirmButton, DataTable, Section } from "../components/ac-ui"

/**
 * B148-05 bulk price update preview: paste "SKU,price" rows, see each row's
 * new margin against the 20 % floor; blocked rows are highlighted. Apply
 * writes only the passing rows (the server judges them again) and records an
 * audit entry. Nothing is applied without the confirmation.
 */
const BulkPricesPage = () => {
  const { t, i18n } = useTranslation()
  const textId = useId()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [text, setText] = useState("")
  const [preview, setPreview] = useState<BulkPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const action = useAcAction<BulkPreview>()
  const money = (m: number | null) => formatMinor(m, "eur", i18n.language)

  const runPreview = async () => {
    if (!storeId) return
    setError(null)
    const r = await action.mutateAsync(bulkPreviewRequest(storeId, text))
    if (r.ok) setPreview(r.data)
    else {
      setPreview(null)
      setError(t("acControl.bulkPrices.previewFailed", { code: r.code }))
    }
  }

  const cell = (r: BulkRow, v: string) => (
    <span className={isBlocked(r.status) ? "text-ui-fg-error" : undefined}>
      {v}
    </span>
  )

  return (
    <CcShell page="bulkPrices">
      <Section title={t("acControl.bulkPrices.input")}>
        {!storeId && (
          <Text size="small" className="text-ui-fg-muted">
            {t("acControl.bulkPrices.storeHint")}
          </Text>
        )}
        <div className="flex flex-col gap-1">
          <Label htmlFor={textId} size="small">
            {t("acControl.bulkPrices.rowsLabel")}
          </Label>
          <Textarea
            id={textId}
            rows={8}
            value={text}
            placeholder={"DEMO-MUG-STD,12.95\nDEMO-TOTE-STD;14,50"}
            onChange={(e) => {
              setText(e.target.value)
              setPreview(null)
            }}
            aria-describedby={`${textId}-hint`}
          />
          <Text
            id={`${textId}-hint`}
            size="xsmall"
            className="text-ui-fg-muted"
          >
            {t("acControl.bulkPrices.rowsHint")}
          </Text>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="small"
            variant="secondary"
            disabled={!storeId || !text.trim() || action.isPending}
            onClick={runPreview}
          >
            {t("acControl.bulkPrices.preview")}
          </Button>
          {error && (
            <Text size="small" className="text-ui-fg-error" role="alert">
              {error}
            </Text>
          )}
        </div>
      </Section>
      {preview && storeId && (
        <Section
          title={t("acControl.bulkPrices.result", {
            passing: preview.summary.passing,
            total: preview.summary.total,
          })}
          actions={
            <ConfirmButton
              label={t("acControl.bulkPrices.apply", {
                count: preview.summary.passing,
              })}
              request={bulkApplyRequest(storeId, preview)}
              disabledReason={t("acControl.bulkPrices.nothingToApply")}
              onDone={() => setPreview(null)}
            />
          }
        >
          <DataTable
            caption={t("acControl.bulkPrices.result", {
              passing: preview.summary.passing,
              total: preview.summary.total,
            })}
            rows={preview.rows}
            rowKey={(r) => String(r.line)}
            columns={[
              {
                key: "line",
                header: "#",
                cell: (r) => cell(r, String(r.line)),
              },
              {
                key: "sku",
                header: t("acControl.bulkPrices.sku"),
                cell: (r) => (
                  <span className="font-mono txt-compact-xsmall">
                    {cell(r, r.sku ?? "—")}
                  </span>
                ),
              },
              {
                key: "current",
                header: t("acControl.bulkPrices.current"),
                cell: (r) => cell(r, money(r.current_minor)),
              },
              {
                key: "new",
                header: t("acControl.bulkPrices.new"),
                cell: (r) => cell(r, money(r.new_minor)),
              },
              {
                key: "margin",
                header: t("acControl.bulkPrices.margin"),
                cell: (r) =>
                  cell(
                    r,
                    `${r.margin_bp === null ? "—" : bpToPercent(r.margin_bp)} / ${bpToPercent(r.floor_bp)}`
                  ),
              },
              {
                key: "status",
                header: t("acControl.filters.status"),
                cell: (r) => (
                  <Badge size="2xsmall" color={statusColor(r.status)}>
                    {t(statusKey(r.status))}
                    {r.code ? ` (${r.code})` : ""}
                  </Badge>
                ),
              },
            ]}
          />
          <Text size="xsmall" className="text-ui-fg-muted">
            {t("acControl.bulkPrices.applyNote")}
          </Text>
        </Section>
      )}
    </CcShell>
  )
}

export default BulkPricesPage
