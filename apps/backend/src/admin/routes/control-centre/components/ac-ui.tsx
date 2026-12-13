import {
  Badge,
  Button,
  Container,
  Heading,
  Prompt,
  Table,
  Text,
  toast,
} from "@medusajs/ui"
import { useId, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link, useLocation } from "react-router-dom"
import type { AcRequest } from "../../../lib/ac-api"
import {
  describeRequest,
  freshness,
  type EvidenceLabel,
} from "../../../lib/ac-format"
import { useAcAction, useAcQuery, useStoreScope } from "../../../lib/ac-hooks"
import { CC_PAGES, type CcPageKey } from "../../../lib/ac-pages"
import { GLOBAL_SCOPE, reads } from "../../../lib/ac-requests"

export { CC_PAGES }

export function CcNav() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  return (
    <nav aria-label={t("acControl.nav.label")} className="flex flex-wrap gap-2">
      {CC_PAGES.map((p) => {
        const current = pathname.replace(/\/$/, "").endsWith(p.path)
        return (
          <Link
            key={p.path}
            to={p.path}
            aria-current={current ? "page" : undefined}
            className={
              "txt-compact-small rounded-md px-2 py-1 outline-none focus-visible:shadow-borders-focus " +
              (current
                ? "bg-ui-bg-base-pressed text-ui-fg-base font-medium"
                : "text-ui-fg-subtle hover:bg-ui-bg-base-hover")
            }
          >
            {t(`acControl.pages.${p.key}`)}
          </Link>
        )
      })}
    </nav>
  )
}

type SalesChannel = { id: string; name: string }

/** Store scope picker (sales channel = store until store_profile, contract 2.3). */
export function StorePicker({
  allowGlobal = false,
}: {
  allowGlobal?: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  const [scope, setScope] = useStoreScope()
  const channels = useAcQuery<{ sales_channels: SalesChannel[] }>(
    reads.salesChannels()
  )
  const list = channels.data?.sales_channels ?? []
  const value = scope ?? ""
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="txt-compact-small text-ui-fg-subtle">
        {t("acControl.store.label")}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => setScope(e.target.value || null)}
        className="txt-compact-small rounded-md border border-ui-border-base bg-ui-bg-field px-2 py-1 text-ui-fg-base focus-visible:shadow-borders-focus outline-none"
      >
        <option value="">{t("acControl.store.choose")}</option>
        {allowGlobal && (
          <option value={GLOBAL_SCOPE}>{t("acControl.store.global")}</option>
        )}
        {list.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({c.id})
          </option>
        ))}
      </select>
    </div>
  )
}

export function CcShell({
  page,
  children,
  allowGlobal,
  scoped = true,
}: {
  page: CcPageKey
  children: ReactNode
  allowGlobal?: boolean
  scoped?: boolean
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-y-3">
      <Container className="flex flex-col gap-y-3 px-6 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <Heading level="h1">{t(`acControl.pages.${page}`)}</Heading>
            <Text size="small" className="text-ui-fg-subtle">
              {t(`acControl.intro.${page}`)}
            </Text>
          </div>
          {scoped && <StorePicker allowGlobal={allowGlobal} />}
        </div>
        <CcNav />
      </Container>
      {children}
    </div>
  )
}

/** Evidence label as it is (contract 2.5); SIMULATED stands out. */
export function LabelBadge({ label }: { label: EvidenceLabel }) {
  const { t } = useTranslation()
  const color =
    label === "simulated"
      ? "purple"
      : label === "actual"
        ? "green"
        : label === "unknown"
          ? "red"
          : "orange"
  return (
    <Badge
      size="2xsmall"
      color={color}
      aria-label={t("acControl.labels.aria", {
        label: t(`acControl.labels.${label}`),
      })}
    >
      {t(`acControl.labels.${label}`)}
    </Badge>
  )
}

export function FreshnessNote({ updatedAt }: { updatedAt: number }) {
  const { t } = useTranslation()
  if (!updatedAt) return null
  const f = freshness(updatedAt)
  return (
    <Text
      size="xsmall"
      className={f.stale ? "text-ui-fg-error" : "text-ui-fg-subtle"}
    >
      {f.stale
        ? t("acControl.freshness.stale", { seconds: f.seconds })
        : t("acControl.freshness.fresh", { seconds: f.seconds })}
    </Text>
  )
}

export function Section({
  title,
  children,
  actions,
}: {
  title: string
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <Container className="flex flex-col gap-y-3 px-6 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level="h2">{title}</Heading>
        {actions}
      </div>
      {children}
    </Container>
  )
}

export function NeedStore() {
  const { t } = useTranslation()
  return (
    <Container className="px-6 py-4" role="status">
      <Text>{t("acControl.store.needed")}</Text>
    </Container>
  )
}

/** Loading, error and empty states for a read. */
export function QueryState({
  query,
  empty,
  children,
}: {
  query: { isLoading: boolean; error: Error | null; dataUpdatedAt: number }
  empty?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation()
  if (query.isLoading) {
    return (
      <Text size="small" role="status" className="text-ui-fg-subtle">
        {t("acControl.state.loading")}
      </Text>
    )
  }
  if (query.error) {
    const e = query.error as Error & { code?: string; status?: number }
    return (
      <Text size="small" role="alert" className="text-ui-fg-error">
        {t("acControl.state.error", {
          code: e.code ?? "error",
          message: e.message,
        })}
      </Text>
    )
  }
  return (
    <div className="flex flex-col gap-y-2">
      <FreshnessNote updatedAt={query.dataUpdatedAt} />
      {empty ? (
        <Text size="small" className="text-ui-fg-subtle">
          {t("acControl.state.empty")}
        </Text>
      ) : (
        children
      )}
    </div>
  )
}

export type Column<R> = {
  key: string
  header: string
  cell: (row: R) => ReactNode
}

export function DataTable<R>({
  columns,
  rows,
  rowKey,
  caption,
}: {
  columns: Column<R>[]
  rows: R[]
  rowKey: (r: R) => string
  caption: string
}) {
  return (
    <div
      className="overflow-x-auto outline-none focus-visible:shadow-borders-focus"
      tabIndex={0}
      role="region"
      aria-label={caption}
    >
      <Table>
        <caption className="sr-only">{caption}</caption>
        <Table.Header>
          <Table.Row>
            {columns.map((c) => (
              <Table.HeaderCell key={c.key} scope="col">
                {c.header}
              </Table.HeaderCell>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((r) => (
            <Table.Row key={rowKey(r)}>
              {columns.map((c) => (
                <Table.Cell key={c.key}>{c.cell(r)}</Table.Cell>
              ))}
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    </div>
  )
}

/**
 * A control that changes something: asks for confirmation and shows the
 * exact request it will send (brief item 3). The backend decides; the
 * answer (including 403 governance or approval codes) is shown as it is.
 */
export function ConfirmButton({
  label,
  request,
  danger = false,
  disabled = false,
  disabledReason,
  onDone,
}: {
  label: string
  request: AcRequest | null
  danger?: boolean
  disabled?: boolean
  disabledReason?: string
  onDone?: (data: unknown) => void
}) {
  const { t } = useTranslation()
  const action = useAcAction()
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const off = disabled || !request || action.isPending
  const whyId = useId()
  return (
    <span className="inline-flex flex-col gap-1">
      <Prompt
        open={open}
        onOpenChange={setOpen}
        variant={danger ? "danger" : "confirmation"}
      >
        <Button
          size="small"
          variant={danger ? "danger" : "secondary"}
          disabled={off}
          title={disabled ? disabledReason : undefined}
          aria-describedby={
            disabled && disabledReason ? `${whyId}-why` : undefined
          }
          onClick={() => setOpen(true)}
        >
          {label}
        </Button>
        <Prompt.Content>
          <Prompt.Header>
            <Prompt.Title>
              {t("acControl.confirm.title", { action: label })}
            </Prompt.Title>
            <Prompt.Description>
              {t("acControl.confirm.description")}
            </Prompt.Description>
          </Prompt.Header>
          <div className="px-6">
            <pre
              tabIndex={0}
              className="txt-compact-xsmall max-h-64 outline-none focus-visible:shadow-borders-focus overflow-auto rounded-md bg-ui-bg-subtle p-3 font-mono text-ui-fg-base"
              aria-label={t("acControl.confirm.requestAria")}
            >
              {request ? describeRequest(request) : ""}
            </pre>
          </div>
          <Prompt.Footer>
            <Prompt.Cancel>{t("acControl.confirm.cancel")}</Prompt.Cancel>
            <Prompt.Action
              onClick={async () => {
                if (!request) return
                const r = await action.mutateAsync(request)
                if (r.ok) {
                  setResult(t("acControl.confirm.done"))
                  toast.success(t("acControl.confirm.done"))
                  onDone?.(r.data)
                } else {
                  const msg = t("acControl.confirm.failed", {
                    status: r.status,
                    code: r.code,
                    message: r.message,
                  })
                  setResult(msg)
                  toast.error(msg)
                }
              }}
            >
              {t("acControl.confirm.send")}
            </Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>
      {disabled && disabledReason && (
        <span id={`${whyId}-why`} className="sr-only">
          {disabledReason}
        </span>
      )}
      <span aria-live="polite" className="txt-compact-xsmall text-ui-fg-subtle">
        {result}
      </span>
    </span>
  )
}

/** Accessible native select with a visible label. */
export function LabeledSelect<V extends string>({
  label,
  value,
  options,
  onChange,
  optionLabel,
  includeEmpty,
}: {
  label: string
  value: V | ""
  options: readonly V[]
  onChange: (v: V | "") => void
  optionLabel?: (v: V) => string
  includeEmpty?: string
}) {
  const id = useId()
  return (
    <span className="inline-flex items-center gap-2">
      <label htmlFor={id} className="txt-compact-small text-ui-fg-subtle">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value as V | "")}
        className="txt-compact-small rounded-md border border-ui-border-base bg-ui-bg-field px-2 py-1 text-ui-fg-base outline-none focus-visible:shadow-borders-focus"
      >
        {includeEmpty !== undefined && <option value="">{includeEmpty}</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {optionLabel ? optionLabel(o) : o}
          </option>
        ))}
      </select>
    </span>
  )
}
