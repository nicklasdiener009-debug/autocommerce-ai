import { Input, Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime } from "../../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../../lib/ac-hooks"
import {
  completePrivacyRequest,
  PRIVACY_COMPLETE_RESOLUTIONS,
  type PrivacyCompleteResolution,
} from "../../../../lib/ac-requests-b111"
import { GLOBAL_SCOPE, reads } from "../../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  DataTable,
  LabeledSelect,
  NeedStore,
  QueryState,
  Section,
} from "../../components/ac-ui"

type Row = { id: string; kind: string; status: string; due_at: string }

function options(kind: string): readonly PrivacyCompleteResolution[] {
  return (
    (
      PRIVACY_COMPLETE_RESOLUTIONS as Record<
        string,
        readonly PrivacyCompleteResolution[]
      >
    )[kind] ?? []
  )
}

function Complete({ store, row }: { store: string; row: Row }) {
  const { t } = useTranslation()
  const opts = options(row.kind)
  const [res, setRes] = useState<PrivacyCompleteResolution | "">(opts[0] ?? "")
  const [email, setEmail] = useState("")
  if (opts.length === 0)
    return (
      <Text size="xsmall" className="text-ui-fg-muted">
        {t("acControl.privacyComplete.apiOnly")}
      </Text>
    )
  const needsEmail = res === "corrected"
  const ready = res !== "" && (!needsEmail || /^\S+@\S+\.\S+$/.test(email))
  return (
    <div className="flex flex-wrap items-end gap-2">
      <LabeledSelect
        label={t("acControl.privacyComplete.resolution")}
        value={res}
        options={opts}
        onChange={(v) => setRes(v)}
        optionLabel={(v) => t(`acControl.privacyComplete.res.${v}`)}
      />
      {needsEmail ? (
        <Input
          size="small"
          type="email"
          aria-label={t("acControl.privacyComplete.email")}
          placeholder={t("acControl.privacyComplete.email")}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      ) : null}
      <ConfirmButton
        label={t("acControl.privacyComplete.complete")}
        disabled={!ready}
        request={
          ready && res
            ? completePrivacyRequest(store, row.id, res, email)
            : null
        }
      />
    </div>
  )
}

const PrivacyCompletePage = () => {
  const { t, i18n } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const q = useAcQuery<{ requests: Row[]; count: number }>(
    storeId
      ? reads.privacyRequests(storeId, { status: "in_progress", limit: 100 })
      : null,
    { refetchMs: 60_000 }
  )
  const rows = q.data?.requests ?? []
  return (
    <CcShell page="privacy">
      {!storeId ? (
        <NeedStore />
      ) : (
        <Section title={t("acControl.privacyComplete.title")}>
          <QueryState query={q} empty={rows.length === 0}>
            <DataTable
              caption={t("acControl.privacyComplete.title")}
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                {
                  key: "kind",
                  header: t("acControl.privacy.kind"),
                  cell: (r) => <span>{r.kind}</span>,
                },
                {
                  key: "due",
                  header: t("acControl.privacy.due"),
                  cell: (r) => (
                    <span>{formatDateTime(r.due_at, i18n.language)}</span>
                  ),
                },
                {
                  key: "actions",
                  header: "",
                  cell: (r) => <Complete store={storeId} row={r} />,
                },
              ]}
            />
          </QueryState>
          <Text size="xsmall" className="text-ui-fg-muted">
            {t("acControl.privacyComplete.note")}
          </Text>
        </Section>
      )}
    </CcShell>
  )
}

export default PrivacyCompletePage
