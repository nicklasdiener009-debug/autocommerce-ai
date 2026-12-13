import { Badge, Input, Label, Text } from "@medusajs/ui"
import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime } from "../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import { isPaused, type PauseLike } from "../../../lib/ac-overview"
import {
  ACTION_CATEGORIES,
  actions,
  GLOBAL_SCOPE,
  isReasonCode,
  pauseTargetError,
  reads,
  type PauseScope,
} from "../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  DataTable,
  QueryState,
  Section,
} from "../components/ac-ui"

type Pause = PauseLike & {
  id: string
  reason: string
  set_by_type: string
  set_by: string
  set_at: string
}

type Switch = { scope: PauseScope; target: string | null }

const PausesPage = () => {
  const { t, i18n } = useTranslation()
  const reasonId = useId()
  const [store] = useStoreScope()
  const [reason, setReason] = useState("")
  const valid = isReasonCode(reason)
  const q = useAcQuery<{ current: Pause[]; history?: Pause[] }>(
    reads.pauses(true),
    { refetchMs: 15_000 }
  )
  const current = q.data?.current ?? []
  const storeId = store && store !== GLOBAL_SCOPE ? store : null

  const switches: Switch[] = [
    { scope: "global", target: null },
    ...(storeId ? [{ scope: "store" as const, target: storeId }] : []),
    ...ACTION_CATEGORIES.map((c) => ({
      scope: "action_category" as const,
      target: c,
    })),
    { scope: "supplier_orders", target: null },
    { scope: "advertising", target: null },
    { scope: "price_changes", target: null },
    { scope: "publication", target: null },
    { scope: "customer_messages", target: null },
  ]

  return (
    <CcShell page="pauses">
      <Section title={t("acControl.pauses.switches")}>
        <div className="flex flex-col gap-1">
          <Label htmlFor={reasonId} size="small">
            {t("acControl.pauses.reason")}
          </Label>
          <Input
            id={reasonId}
            size="small"
            className="max-w-xs"
            value={reason}
            placeholder="owner_stop"
            onChange={(e) => setReason(e.target.value.trim())}
            aria-invalid={reason !== "" && !valid}
            aria-describedby={`${reasonId}-hint`}
          />
          <Text
            id={`${reasonId}-hint`}
            size="xsmall"
            className={
              reason !== "" && !valid ? "text-ui-fg-error" : "text-ui-fg-subtle"
            }
          >
            {t("acControl.pauses.reasonHint")}
          </Text>
        </div>
        {!storeId && (
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t("acControl.pauses.storeHint")}
          </Text>
        )}
        <QueryState query={q}>
          <ul className="flex flex-col divide-y divide-ui-border-base">
            {switches.map((s) => {
              const paused = isPaused(current, s.scope, s.target)
              const req =
                valid && !pauseTargetError(s.scope, s.target)
                  ? paused
                    ? actions.liftPause(s.scope, s.target, reason)
                    : actions.setPause(s.scope, s.target, reason)
                  : null
              return (
                <li
                  key={`${s.scope}:${s.target ?? ""}`}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <span className="flex items-center gap-2">
                    <Text size="small" weight="plus">
                      {t(`acControl.pauses.scopes.${s.scope}`)}
                      {s.target
                        ? ` · ${s.scope === "action_category" ? t(`acControl.pauses.categories.${s.target}`) : s.target}`
                        : ""}
                    </Text>
                    <Badge size="2xsmall" color={paused ? "red" : "green"}>
                      {paused
                        ? t("acControl.pauses.paused")
                        : t("acControl.pauses.running")}
                    </Badge>
                  </span>
                  <ConfirmButton
                    danger={!paused}
                    label={
                      paused
                        ? t("acControl.pauses.lift")
                        : t("acControl.pauses.activate")
                    }
                    request={req}
                    disabledReason={t("acControl.pauses.reasonHint")}
                  />
                </li>
              )
            })}
          </ul>
        </QueryState>
        <Text size="xsmall" className="text-ui-fg-subtle">
          {t("acControl.pauses.note")}
        </Text>
      </Section>
      <Section title={t("acControl.pauses.history")}>
        <QueryState query={q} empty={(q.data?.history ?? []).length === 0}>
          <DataTable
            caption={t("acControl.pauses.history")}
            rows={q.data?.history ?? []}
            rowKey={(p) => p.id}
            columns={[
              {
                key: "at",
                header: t("acControl.pauses.at"),
                cell: (p) => (
                  <span>{formatDateTime(p.set_at, i18n.language)}</span>
                ),
              },
              {
                key: "scope",
                header: t("acControl.budgets.scope"),
                cell: (p) => (
                  <span>
                    {p.scope}
                    {p.target ? ` · ${p.target}` : ""}
                  </span>
                ),
              },
              {
                key: "active",
                header: t("acControl.filters.status"),
                cell: (p) => (
                  <span>
                    {p.active
                      ? t("acControl.pauses.paused")
                      : t("acControl.pauses.running")}
                  </span>
                ),
              },
              {
                key: "reason",
                header: t("acControl.pauses.reason"),
                cell: (p) => <span>{p.reason}</span>,
              },
              {
                key: "by",
                header: t("acControl.pauses.by"),
                cell: (p) => (
                  <span className="font-mono txt-compact-xsmall">
                    {p.set_by_type}:{p.set_by}
                  </span>
                ),
              },
            ]}
          />
        </QueryState>
      </Section>
    </CcShell>
  )
}

export default PausesPage
