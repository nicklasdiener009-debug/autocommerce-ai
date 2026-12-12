import { Button, Input, Label, Text } from "@medusajs/ui"
import { useEffect, useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { formatDateTime } from "../../../lib/ac-format"
import { useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import { reads } from "../../../lib/ac-requests"
import {
  CcShell,
  DataTable,
  NeedStore,
  QueryState,
  Section,
} from "../components/ac-ui"

type Entry = {
  id: string
  event: string
  action: string
  at: string
  actor_type: string
  actor_id: string
  resource: { type: string; id: string }
  reason_code: string | null
}

const PAGE = 50

/** The value, but only after it stopped changing for `ms`. */
function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const h = setTimeout(() => setV(value), ms)
    return () => clearTimeout(h)
  }, [value, ms])
  return v
}

const AuditPage = () => {
  const { t, i18n } = useTranslation()
  const actorId = useId()
  const actionId = useId()
  const [store] = useStoreScope()
  const [actor, setActor] = useState("")
  const [action, setAction] = useState("")
  const [offset, setOffset] = useState(0)
  const dActor = useDebounced(actor)
  const dAction = useDebounced(action)
  const q = useAcQuery<{ entries: Entry[] }>(
    store
      ? reads.audit(store, {
          actor_id: dActor || undefined,
          action: dAction || undefined,
          limit: PAGE,
          offset,
        })
      : null,
    { refetchMs: 30_000 }
  )
  const rows = q.data?.entries ?? []
  return (
    <CcShell page="audit" allowGlobal>
      {!store ? (
        <NeedStore />
      ) : (
        <Section title={t("acControl.pages.audit")}>
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor={actorId} size="small">
                {t("acControl.audit.actorFilter")}
              </Label>
              <Input
                id={actorId}
                size="small"
                value={actor}
                onChange={(e) => {
                  setActor(e.target.value.trim())
                  setOffset(0)
                }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor={actionId} size="small">
                {t("acControl.audit.actionFilter")}
              </Label>
              <Input
                id={actionId}
                size="small"
                value={action}
                onChange={(e) => {
                  setAction(e.target.value.trim())
                  setOffset(0)
                }}
              />
            </div>
          </div>
          <Text size="xsmall" className="text-ui-fg-muted">
            {t("acControl.audit.note")}
          </Text>
          <QueryState query={q} empty={rows.length === 0}>
            <DataTable
              caption={t("acControl.pages.audit")}
              rows={rows}
              rowKey={(e) => e.id}
              columns={[
                {
                  key: "at",
                  header: t("acControl.audit.when"),
                  cell: (e) => (
                    <span>{formatDateTime(e.at, i18n.language)}</span>
                  ),
                },
                {
                  key: "event",
                  header: t("acControl.audit.event"),
                  cell: (e) => <span>{e.event}</span>,
                },
                {
                  key: "action",
                  header: t("acControl.audit.action"),
                  cell: (e) => <span>{e.action}</span>,
                },
                {
                  key: "actor",
                  header: t("acControl.audit.actor"),
                  cell: (e) => (
                    <span className="font-mono txt-compact-xsmall">
                      {e.actor_type}:{e.actor_id}
                    </span>
                  ),
                },
                {
                  key: "resource",
                  header: t("acControl.audit.resource"),
                  cell: (e) => (
                    <span className="font-mono txt-compact-xsmall">
                      {e.resource.type}:{e.resource.id}
                    </span>
                  ),
                },
                {
                  key: "reason",
                  header: t("acControl.audit.reason"),
                  cell: (e) => <span>{e.reason_code ?? ""}</span>,
                },
              ]}
            />
          </QueryState>
          <div className="flex gap-2">
            <Button
              size="small"
              variant="secondary"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE))}
            >
              {t("acControl.audit.prev")}
            </Button>
            <Button
              size="small"
              variant="secondary"
              disabled={rows.length < PAGE}
              onClick={() => setOffset(offset + PAGE)}
            >
              {t("acControl.audit.more")}
            </Button>
          </div>
        </Section>
      )}
    </CcShell>
  )
}

export default AuditPage
