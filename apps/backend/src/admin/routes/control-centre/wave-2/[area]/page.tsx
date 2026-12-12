import { Text } from "@medusajs/ui"
import { useTranslation } from "react-i18next"
import { useParams } from "react-router-dom"
import { firstRowList, wave2Area } from "../../../../lib/ac-capability"
import { useCapability, useStoreScope } from "../../../../lib/ac-hooks"
import { GLOBAL_SCOPE } from "../../../../lib/ac-requests"
import type { CcPageKey } from "../../../../lib/ac-pages"
import {
  CcShell,
  DataTable,
  FreshnessNote,
  humanise,
  Section,
} from "../../components/ac-ui"

const KEY_TO_PAGE: Record<string, CcPageKey> = {
  "post-purchase": "postPurchase",
  "order-ops": "orderOps",
  pricing: "pricing",
  marketing: "marketing",
  stores: "stores",
  "commerce-ceo": "commerceCeo",
}

/**
 * Wave 2 areas (brief item 2): the page probes the area's read route and
 * shows "not available yet" on 404. Once the route is merged it shows the
 * read answer as a read-only table; it offers no controls until a dedicated
 * view is built against the merged contract.
 */
function Area({ areaKey }: { areaKey: string }) {
  const { t } = useTranslation()
  const area = wave2Area(areaKey)!
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : undefined
  const cap = useCapability(area, storeId)
  const table =
    cap.data?.capability === "available"
      ? firstRowList(cap.data.data)
      : undefined
  return (
    <CcShell page={KEY_TO_PAGE[area.key]}>
      <Section title={t("acControl.wave2.status")}>
        {cap.isLoading ? (
          <Text size="small" role="status">
            {t("acControl.state.loading")}
          </Text>
        ) : cap.data?.capability === "unavailable" ? (
          <Text role="status" weight="plus">
            {t("acControl.state.notAvailableYet")}
          </Text>
        ) : cap.data?.capability === "error" || !cap.data ? (
          <Text role="alert" className="text-ui-fg-error">
            {t("acControl.wave2.error", { status: cap.data?.status ?? 0 })}
          </Text>
        ) : (
          <div className="flex flex-col gap-2">
            <Text role="status">
              {t("acControl.wave2.available", { status: cap.data.status })}
            </Text>
            <FreshnessNote updatedAt={cap.dataUpdatedAt} />
            {cap.data.status >= 400 ? (
              <Text size="small" className="text-ui-fg-subtle">
                {t("acControl.wave2.needsScope", { code: cap.data.code ?? "" })}
              </Text>
            ) : table ? (
              <DataTable
                caption={humanise(table.key)}
                rows={table.rows.map((r, i) => ({ ...r, __i: String(i) }))}
                rowKey={(r) => r.__i}
                columns={table.columns.map((c) => ({
                  key: c,
                  header: humanise(c),
                  cell: (r: Record<string, string>) => <span>{r[c]}</span>,
                }))}
              />
            ) : (
              <Text size="small" className="text-ui-fg-subtle">
                {t("acControl.state.empty")}
              </Text>
            )}
            <Text size="xsmall" className="text-ui-fg-muted">
              {t("acControl.wave2.readOnly")}
            </Text>
          </div>
        )}
        <details>
          <summary className="txt-compact-xsmall cursor-pointer text-ui-fg-muted">
            {t("acControl.wave2.technical")}
          </summary>
          <Text size="xsmall" className="font-mono text-ui-fg-muted">
            GET {area.probe}
            {area.source === "guess" ? ` (${t("acControl.wave2.guess")})` : ""}
          </Text>
        </details>
      </Section>
    </CcShell>
  )
}

const Wave2Page = () => {
  const { t } = useTranslation()
  const { area } = useParams()
  if (!area || !wave2Area(area)) {
    return (
      <CcShell page="overview" scoped={false}>
        <Section title={t("acControl.wave2.unknown")}>
          <Text size="small">{t("acControl.wave2.unknown")}</Text>
        </Section>
      </CcShell>
    )
  }
  return <Area key={area} areaKey={area} />
}

export default Wave2Page
