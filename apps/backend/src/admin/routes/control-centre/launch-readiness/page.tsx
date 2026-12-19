import { Badge, Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime } from "../../../lib/ac-format"
import { useAcQuery } from "../../../lib/ac-hooks"
import { actions, reads } from "../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  DataTable,
  QueryState,
  Section,
} from "../components/ac-ui"

type Check = {
  id: string
  status: "ok" | "warn" | "fail" | "manual"
  label: { nl: string; en: string }
  detail: { nl: string; en: string }
}
type Run = {
  id: string
  mode: string
  contacts_erased: number
  support_messages_redacted: number
  privacy_details_cleared: number
  failed_steps: number
  created_at: string
}
type Dry = {
  dry_run: {
    contacts_erased: number
    support_messages_redacted: number
    privacy_details_cleared: number
  } | null
}

const COLOR = {
  ok: "green",
  warn: "orange",
  fail: "red",
  manual: "blue",
} as const

const LaunchReadinessPage = () => {
  const { t, i18n } = useTranslation()
  const lang = i18n.language?.startsWith("nl") ? "nl" : "en"
  const [dry, setDry] = useState<Dry["dry_run"]>(null)
  const q = useAcQuery<{
    summary: { fail: number; ready: boolean }
    checks: Check[]
  }>(reads.launchReadiness())
  const runs = useAcQuery<{ runs: Run[] }>(reads.retentionReport())
  return (
    <CcShell page="launchReadiness" scoped={false}>
      <Section title={t("acControl.readiness.s")}>
        <QueryState query={q}>
          <Text size="small" weight="plus">
            {q.data?.summary.ready
              ? t("acControl.readiness.ready")
              : t("acControl.readiness.notReady", {
                  n: q.data?.summary.fail ?? 0,
                })}
          </Text>
          <DataTable
            caption={t("acControl.readiness.s")}
            rowKey={(c: Check) => c.id}
            rows={q.data?.checks ?? []}
            columns={[
              {
                key: "check",
                header: t("acControl.readiness.check"),
                cell: (c: Check) => c.label[lang],
              },
              {
                key: "status",
                header: t("acControl.readiness.status"),
                cell: (c: Check) => (
                  <Badge size="2xsmall" color={COLOR[c.status]}>
                    {t(`acControl.readiness.${c.status}`)}
                  </Badge>
                ),
              },
              {
                key: "detail",
                header: t("acControl.readiness.detail"),
                cell: (c: Check) => c.detail[lang],
              },
            ]}
          />
        </QueryState>
      </Section>
      <Section title={t("acControl.readiness.ret")}>
        <ConfirmButton
          label={t("acControl.readiness.dry")}
          request={actions.retentionDryRun()}
          onDone={(d) => {
            setDry((d as Dry).dry_run)
            void runs.refetch()
          }}
        />
        {dry && (
          <Text size="small">
            {t("acControl.readiness.dryDone", {
              contacts: dry.contacts_erased,
              messages: dry.support_messages_redacted,
              details: dry.privacy_details_cleared,
            })}
          </Text>
        )}
        <QueryState query={runs}>
          <Text size="small" weight="plus">
            {t("acControl.readiness.runs")}
          </Text>
          {(runs.data?.runs ?? []).length === 0 ? (
            <Text size="small">{t("acControl.readiness.noRuns")}</Text>
          ) : (
            <DataTable
              caption={t("acControl.readiness.runs")}
              rowKey={(r: Run) => r.id}
              rows={runs.data?.runs ?? []}
              columns={[
                {
                  key: "when",
                  header: t("acControl.readiness.when"),
                  cell: (r: Run) => formatDateTime(r.created_at, i18n.language),
                },
                {
                  key: "mode",
                  header: t("acControl.readiness.mode"),
                  cell: (r: Run) => r.mode,
                },
                {
                  key: "c",
                  header: "contacts",
                  cell: (r: Run) => r.contacts_erased,
                },
                {
                  key: "m",
                  header: "support",
                  cell: (r: Run) => r.support_messages_redacted,
                },
                {
                  key: "p",
                  header: "privacy",
                  cell: (r: Run) => r.privacy_details_cleared,
                },
              ]}
            />
          )}
        </QueryState>
      </Section>
    </CcShell>
  )
}

export default LaunchReadinessPage
