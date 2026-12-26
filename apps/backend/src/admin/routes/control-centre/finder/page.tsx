import { Badge, Text } from "@medusajs/ui"
import { useEffect, useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { bpToPercent, formatMinor } from "../../../lib/ac-format"
import { useAcQuery } from "../../../lib/ac-hooks"
import {
  canSendToValidation,
  type FinderRow,
  latestRunByLink,
  minorRange,
  scoreToPoints,
} from "../../../lib/ac-finder"
import type { RunRow } from "../../../lib/ac-launch"
import { actions, reads } from "../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  EnumText,
  QueryState,
  Section,
} from "../components/ac-ui"

type Store = { id: string; market: string; storefront_url: string }

function FinderRowItem({
  row,
  storeId,
  run,
}: {
  row: FinderRow
  storeId: string
  run: RunRow | undefined
}) {
  const { t, i18n } = useTranslation()
  const eur = (minor: number) => formatMinor(minor, "EUR", i18n.language)
  const cost = minorRange(row.cost_minor, eur)
  const price = minorRange(row.price_minor, eur)
  const unknown = t("acControl.finder.unknown")
  return (
    <li className="flex flex-col gap-2 rounded-md border border-ui-border-base p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-col">
          <span className="txt-compact-small-plus">
            {row.title ?? row.product_id}
          </span>
          {row.title && (
            <span className="txt-compact-xsmall font-mono text-ui-fg-subtle">
              {row.product_id}
            </span>
          )}
        </span>
        <span className="flex items-center gap-2">
          {row.status === "disqualified" ? (
            <Badge size="2xsmall" color="red">
              {t("acControl.finder.disqualified", {
                codes: (row.score?.disqualifiers ?? []).join(", "),
              })}
            </Badge>
          ) : row.score ? (
            <Badge size="2xsmall" color="blue">
              {scoreToPoints(row.score.total)} ·{" "}
              {t("acControl.finder.confidence", {
                level: row.score.confidence,
              })}
            </Badge>
          ) : (
            <Badge size="2xsmall" color="grey">
              {t("acControl.finder.noScore")}
            </Badge>
          )}
        </span>
      </div>
      <dl className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {(
          [
            ["supplier", row.supplier_id],
            ["cost", cost ?? unknown],
            ["price", price ?? unknown],
            [
              "margin",
              row.margin_bp === null ? unknown : bpToPercent(row.margin_bp),
            ],
            [
              "state",
              row.lifecycle_state === null
                ? "—"
                : t(`acControl.finder.stage.${row.lifecycle_state}`, {
                    defaultValue: String(row.lifecycle_state),
                  }),
            ],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="flex flex-col">
            <dt className="txt-compact-xsmall text-ui-fg-subtle">
              {t(`acControl.finder.${k}`)}
            </dt>
            <dd className="txt-compact-small">{v}</dd>
          </div>
        ))}
        <div className="flex flex-col">
          <dt className="txt-compact-xsmall text-ui-fg-subtle">
            {t("acControl.finder.validation")}
          </dt>
          <dd className="txt-compact-small">
            {run ? (
              <EnumText value={run.effective_status} />
            ) : (
              t("acControl.finder.noRun")
            )}
          </dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-start gap-2">
        <ConfirmButton
          label={t("acControl.finder.send")}
          request={
            storeId && canSendToValidation(row)
              ? actions.validateLink(storeId, row.link_id)
              : null
          }
          disabled={!storeId || !canSendToValidation(row)}
          disabledReason={
            !storeId
              ? t("acControl.finder.needStore")
              : t("acControl.finder.noScore")
          }
        />
        <a
          href="/app/control-centre/launch"
          className="txt-compact-small text-ui-fg-interactive underline"
        >
          {t("acControl.finder.openLaunch")}
        </a>
      </div>
    </li>
  )
}

const FinderPage = () => {
  const { t } = useTranslation()
  const pickerId = useId()
  const stores = useAcQuery<{ stores: Store[] }>(reads.stores())
  const [chosen, setChosen] = useState("")
  const list = stores.data?.stores ?? []
  useEffect(() => {
    if (!chosen && list.length) setChosen(list[0].id)
  }, [chosen, list])
  const [offsets, setOffsets] = useState<number[]>([0])
  const offset = offsets[offsets.length - 1]
  const finder = useAcQuery<{ rows: FinderRow[]; limit: number }>(
    reads.finder(offset)
  )
  const runs = useAcQuery<{ runs: RunRow[] }>(
    chosen ? reads.launchRuns(chosen) : null
  )
  const byLink = latestRunByLink(runs.data?.runs ?? [])
  const rows = finder.data?.rows ?? []
  return (
    <CcShell page="finder" scoped={false}>
      <Section
        title={t("acControl.finder.table")}
        actions={
          <span className="inline-flex items-center gap-2">
            <label
              htmlFor={pickerId}
              className="txt-compact-small text-ui-fg-subtle"
            >
              {t("acControl.finder.store")}
            </label>
            <select
              id={pickerId}
              value={chosen}
              onChange={(e) => setChosen(e.target.value)}
              className="txt-compact-small rounded-md border border-ui-border-base bg-ui-bg-field px-2 py-1 text-ui-fg-base outline-none focus-visible:shadow-borders-focus"
            >
              {list.length === 0 && (
                <option value="">{t("acControl.store.choose")}</option>
              )}
              {list.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.market.toUpperCase()} · {s.storefront_url} ({s.id})
                </option>
              ))}
            </select>
          </span>
        }
      >
        <Text size="xsmall" className="text-ui-fg-muted">
          {t("acControl.finder.note")}
        </Text>
        <QueryState query={finder} empty={rows.length === 0}>
          <ul className="flex flex-col gap-2">
            {rows.map((r) => (
              <FinderRowItem
                key={r.candidate_id}
                row={r}
                storeId={chosen}
                run={byLink.get(r.link_id)}
              />
            ))}
          </ul>
          <div className="flex gap-2 pt-2">
            <button
              type="button"
              disabled={offsets.length < 2}
              onClick={() => setOffsets((o) => o.slice(0, -1))}
              className="txt-compact-small rounded-md border border-ui-border-base px-2 py-1 disabled:opacity-50"
            >
              {t("acControl.finder.prev")}
            </button>
            <button
              type="button"
              disabled={rows.length < (finder.data?.limit ?? 50)}
              onClick={() => setOffsets((o) => [...o, offset + rows.length])}
              className="txt-compact-small rounded-md border border-ui-border-base px-2 py-1 disabled:opacity-50"
            >
              {t("acControl.finder.next")}
            </button>
          </div>
        </QueryState>
      </Section>
    </CcShell>
  )
}

export default FinderPage
