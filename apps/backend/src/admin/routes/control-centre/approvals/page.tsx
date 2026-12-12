import { Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import {
  formatDateTime,
  formatMinor,
  labelOf,
  prettyJson,
} from "../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import {
  actions,
  APPROVAL_DECISIONS,
  DECIDE_REASONS,
  reads,
  type ApprovalDecision,
} from "../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  EnumText,
  enumLabel,
  LabelBadge,
  LabeledSelect,
  NeedStore,
  QueryState,
  Section,
} from "../components/ac-ui"

type Approval = {
  id: string
  action: string
  effect_mode: "live" | "simulation"
  actor_type: string
  actor_id: string
  store_id: string | null
  resource: { type: string; id: string }
  params: Record<string, unknown>
  amount_minor: number | null
  currency: string | null
  reason_code: string
  expires_at: string
  decision: string
  created_at: string
}

const DECISIONS = [
  "pending",
  "approved",
  "rejected",
  "revision_requested",
  "cancelled",
  "expired",
] as const

function ApprovalCard({ a }: { a: Approval }) {
  const { t, i18n } = useTranslation()
  const [decision, setDecision] = useState<ApprovalDecision>("approved")
  const [reason, setReason] = useState<string>(DECIDE_REASONS.approved[0])
  const reasons: readonly string[] = DECIDE_REASONS[decision]
  const pending = a.decision === "pending"
  const label =
    decision === "approved"
      ? t("acControl.approvals.approve")
      : decision === "rejected"
        ? t("acControl.approvals.reject")
        : t("acControl.approvals.revision")
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-ui-border-base p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Text weight="plus">{a.action}</Text>
        <LabelBadge label={labelOf(a)} />
        <Text size="small" className="text-ui-fg-subtle">
          {t("acControl.approvals.requestedBy", {
            type: a.actor_type,
            id: a.actor_id,
          })}{" "}
          ·{" "}
          {t("acControl.approvals.expires", {
            at: formatDateTime(a.expires_at, i18n.language),
          })}
        </Text>
      </div>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 txt-compact-small">
        <dt className="text-ui-fg-subtle">{t("acControl.approvals.amount")}</dt>
        <dd>{formatMinor(a.amount_minor, a.currency, i18n.language)}</dd>
        <dt className="text-ui-fg-subtle">
          {t("acControl.approvals.resource")}
        </dt>
        <dd className="font-mono">
          {a.resource.type}:{a.resource.id}
        </dd>
        <dt className="text-ui-fg-subtle">{t("acControl.approvals.reason")}</dt>
        <dd>
          <EnumText value={a.reason_code} />
        </dd>
        <dt className="text-ui-fg-subtle">
          {t("acControl.approvals.decision")}
        </dt>
        <dd>
          <EnumText value={a.decision} />
        </dd>
      </dl>
      <div>
        <Text size="small" className="text-ui-fg-subtle">
          {t("acControl.approvals.params")}
        </Text>
        <pre className="txt-compact-xsmall max-h-48 overflow-auto rounded-md bg-ui-bg-subtle p-2 font-mono">
          {prettyJson(a.params)}
        </pre>
      </div>
      {pending && (
        <div className="flex flex-wrap items-end gap-2">
          <LabeledSelect
            label={t("acControl.approvals.decision")}
            value={decision}
            options={APPROVAL_DECISIONS}
            onChange={(v) => {
              if (!v) return
              setDecision(v)
              setReason(DECIDE_REASONS[v][0])
            }}
            optionLabel={(v) =>
              v === "approved"
                ? t("acControl.approvals.approve")
                : v === "rejected"
                  ? t("acControl.approvals.reject")
                  : t("acControl.approvals.revision")
            }
          />
          <LabeledSelect
            label={t("acControl.approvals.reasonCode")}
            value={reason}
            options={reasons}
            optionLabel={(v) => enumLabel(t, v)}
            onChange={(v) => v && setReason(v)}
          />
          <ConfirmButton
            danger={decision === "rejected"}
            label={label}
            request={
              reasons.includes(reason)
                ? actions.decideActionApproval(
                    a.store_id ?? "global",
                    a.id,
                    decision,
                    reason
                  )
                : null
            }
          />
        </div>
      )}
    </li>
  )
}

const ApprovalsPage = () => {
  const { t } = useTranslation()
  const [store] = useStoreScope()
  const [decision, setDecision] = useState<(typeof DECISIONS)[number] | "">(
    "pending"
  )
  const q = useAcQuery<{ approvals: Approval[] }>(
    store
      ? reads.approvals(store, { decision: decision || undefined, limit: 100 })
      : null,
    { refetchMs: 30_000 }
  )
  const rows = q.data?.approvals ?? []
  return (
    <CcShell page="approvals" allowGlobal>
      {!store ? (
        <NeedStore />
      ) : (
        <Section
          title={t("acControl.pages.approvals")}
          actions={
            <LabeledSelect
              label={t("acControl.approvals.decision")}
              value={decision}
              options={DECISIONS}
              optionLabel={(v) => enumLabel(t, v)}
              onChange={setDecision}
              includeEmpty={t("acControl.filters.all")}
            />
          }
        >
          <Text size="xsmall" className="text-ui-fg-muted">
            {t("acControl.approvals.note")}
          </Text>
          <QueryState query={q} empty={rows.length === 0}>
            <ul className="flex flex-col gap-3">
              {rows.map((a) => (
                <ApprovalCard key={a.id} a={a} />
              ))}
            </ul>
          </QueryState>
        </Section>
      )}
    </CcShell>
  )
}

export default ApprovalsPage
