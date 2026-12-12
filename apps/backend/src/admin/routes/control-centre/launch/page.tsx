import { Badge, Button, Text } from "@medusajs/ui"
import { useEffect, useId, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  bpToPercent,
  formatDateTime,
  formatMinor,
} from "../../../lib/ac-format"
import { useAcQuery } from "../../../lib/ac-hooks"
import {
  approvalState,
  type CandidateRow,
  deriveRows,
  failureLines,
  minMarginBp,
  nextStep,
  packageIsCurrent,
  readinessGaps,
  runPasses,
  type ApprovalRow,
  type EventRow,
  type LaunchRow,
  type PackageRow,
  type RunRow,
} from "../../../lib/ac-launch"
import { actions, reads } from "../../../lib/ac-requests"
import {
  CcShell,
  ConfirmButton,
  EnumText,
  QueryState,
  Section,
} from "../components/ac-ui"

type Store = {
  id: string
  market: string
  storefront_url: string
  publication_enabled: boolean
  restart_required: boolean
}

type Eligibility = {
  eligible: boolean
  reasons: string[]
  warnings: string[]
}

/** Refused answers as lines: content gate, readiness or eligibility reasons. */
function useErrorText() {
  const { t } = useTranslation()
  return (
    code: string | undefined,
    status: number,
    body?: Record<string, unknown>
  ): string | undefined => {
    const lines = failureLines(
      code,
      body,
      t as unknown as (k: string, v?: Record<string, string>) => string
    )
    if (!lines.length) return undefined
    const head =
      code === "content_gate_failed"
        ? t("acControl.contentGate.content_gate_failed")
        : t("acControl.launch.refused", { status: String(status) })
    return [head, ...lines.map((l) => `• ${l}`)].join("\n")
  }
}

function statusColor(s: string | undefined) {
  if (s === "passed") return "green"
  if (s === "passed_with_warnings") return "orange"
  if (s === "pending") return "blue"
  return s ? "red" : "grey"
}

function Fact({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-col">
      <Text size="xsmall" className="text-ui-fg-subtle">
        {label}
      </Text>
      <div className="txt-compact-small">{children}</div>
    </div>
  )
}

function Prices({ pkg, locale }: { pkg: PackageRow; locale: string }) {
  const { t } = useTranslation()
  if (!pkg.prices.length) return <span>—</span>
  return (
    <ul className="flex flex-col gap-0.5">
      {pkg.prices.map((p) => (
        <li key={`${p.variant_id}:${p.market}`} className="txt-compact-small">
          <span className="font-mono">{p.variant_id}</span> ·{" "}
          {p.market.toUpperCase()} ·{" "}
          {formatMinor(Number(p.amount), p.currency, locale)} ·{" "}
          {t("acControl.launch.margin")} {bpToPercent(p.margin_bp)}
        </li>
      ))}
    </ul>
  )
}

function Detail({ storeId, row }: { storeId: string; row: LaunchRow }) {
  const { t, i18n } = useTranslation()
  const errorText = useErrorText()
  const elig = useAcQuery<Eligibility>(reads.eligibility(storeId, row.link_id))
  const pkg = row.pkg
  const current = packageIsCurrent(row)
  const launchAp = useAcQuery<{ approvals: ApprovalRow[] }>(
    pkg ? reads.packageApprovals("launch", pkg.id, storeId) : null
  )
  const pubAp = useAcQuery<{ approvals: ApprovalRow[] }>(
    pkg ? reads.packageApprovals("publication", pkg.product_id, storeId) : null
  )
  const launch = approvalState(launchAp.data?.approvals ?? [])
  const pub = approvalState(pubAp.data?.approvals ?? [])
  const gaps = readinessGaps(pkg)
  return (
    <div className="flex flex-col gap-3 border-t border-ui-border-base pt-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Fact label={t("acControl.launch.eligibility")}>
          {elig.isLoading ? (
            <span role="status">{t("acControl.state.loading")}</span>
          ) : elig.error ? (
            <span className="text-ui-fg-error">{elig.error.message}</span>
          ) : elig.data?.eligible ? (
            t("acControl.launch.eligible")
          ) : (
            <ul>
              {(elig.data?.reasons ?? []).map((r) => (
                <li key={r}>
                  {t(`acControl.launch.ineligible.${r}`, { defaultValue: r })}
                </li>
              ))}
            </ul>
          )}
        </Fact>
        <Fact label={t("acControl.launch.prices")}>
          {pkg ? (
            <Prices pkg={pkg} locale={i18n.language} />
          ) : (
            t("acControl.launch.noPackage")
          )}
        </Fact>
        <Fact label={t("acControl.launch.readinessTitle")}>
          {!pkg ? (
            "—"
          ) : gaps.length === 0 ? (
            t("acControl.launch.allReady")
          ) : (
            <ul>
              {gaps.map((g) => (
                <li key={g.check_id}>
                  {t(`acControl.launch.readiness.${g.check_id}`, {
                    defaultValue: g.check_id,
                    reason: g.reason ?? "",
                  })}
                </li>
              ))}
            </ul>
          )}
        </Fact>
        <Fact label={t("acControl.launch.approvals")}>
          <div>
            {t("acControl.launch.launchApproval")}:{" "}
            <EnumText value={launch.state} />
          </div>
          <div>
            {t("acControl.launch.publicationApproval")}:{" "}
            <EnumText value={pub.state} />
          </div>
        </Fact>
      </div>
      <Text size="xsmall" className="text-ui-fg-muted">
        {t("acControl.launch.fourEyes")}
      </Text>
      <div className="flex flex-wrap items-start gap-2">
        <ConfirmButton
          label={t("acControl.launch.validate")}
          request={actions.validateLink(storeId, row.link_id)}
          errorText={errorText}
        />
        <ConfirmButton
          label={t("acControl.launch.buildPackage")}
          request={actions.buildPackage(storeId, row.link_id)}
          disabled={!runPasses(row.run)}
          disabledReason={t("acControl.launch.needValidation")}
          errorText={errorText}
        />
        <ConfirmButton
          label={t("acControl.launch.requestLaunch")}
          request={
            pkg
              ? actions.requestPackageApproval(storeId, pkg.id, "launch")
              : null
          }
          disabled={!pkg || !current || launch.state !== "none"}
          disabledReason={t("acControl.launch.needCurrentPackage")}
          errorText={errorText}
        />
        <ConfirmButton
          label={t("acControl.launch.accept")}
          request={
            pkg && launch.id
              ? actions.acceptPackage(storeId, pkg.id, launch.id)
              : null
          }
          disabled={launch.state !== "approved" || !current}
          disabledReason={t("acControl.launch.needApproval")}
          errorText={errorText}
        />
        <ConfirmButton
          label={t("acControl.launch.requestPublication")}
          request={
            pkg
              ? actions.requestPackageApproval(storeId, pkg.id, "publication")
              : null
          }
          disabled={!pkg || !current || pub.state !== "none"}
          disabledReason={t("acControl.launch.needCurrentPackage")}
          errorText={errorText}
        />
        <ConfirmButton
          label={t("acControl.launch.publish")}
          request={
            pkg && pub.id
              ? actions.publishPackage(storeId, pkg.id, pub.id)
              : null
          }
          disabled={pub.state !== "approved" || !current || row.live}
          disabledReason={t("acControl.launch.needApproval")}
          errorText={errorText}
        />
        <ConfirmButton
          danger
          label={t("acControl.launch.unpublish")}
          request={actions.unpublishLink(storeId, row.link_id)}
          disabled={!row.live}
          disabledReason={t("acControl.launch.notLive")}
          errorText={errorText}
        />
      </div>
    </div>
  )
}

function ProductRow({ storeId, row }: { storeId: string; row: LaunchRow }) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const detailId = useId()
  const margin = minMarginBp(row.pkg)
  const step = nextStep(row)
  const status = row.run?.effective_status
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-ui-border-base p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Text weight="plus" className="font-mono">
          {row.product_id || row.link_id}
        </Text>
        <Badge size="2xsmall" color={row.live ? "green" : "grey"}>
          {row.live
            ? t("acControl.launch.live")
            : row.pending
              ? t("acControl.launch.pending")
              : t("acControl.launch.notLive")}
        </Badge>
        <Text size="xsmall" className="text-ui-fg-muted">
          {row.link_id}
        </Text>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Fact label={t("acControl.launch.validation")}>
          <Badge size="2xsmall" color={statusColor(status)}>
            {status ? <EnumText value={status} /> : t("acControl.launch.noRun")}
          </Badge>
        </Fact>
        <Fact label={t("acControl.launch.minMargin")}>
          {margin === null ? "—" : bpToPercent(margin)}
        </Fact>
        <Fact label={t("acControl.launch.nextStep")}>
          {t(`acControl.launch.step.${step}`)}
        </Fact>
        <Fact label={t("acControl.launch.updated")}>
          {formatDateTime(row.activity, i18n.language)}
        </Fact>
      </div>
      <div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((v) => !v)}
          className="txt-compact-small rounded-md border border-ui-border-base px-2 py-1 outline-none hover:bg-ui-bg-base-hover focus-visible:shadow-borders-focus"
        >
          {open ? t("acControl.launch.hide") : t("acControl.launch.show")}
        </button>
      </div>
      <div id={detailId} hidden={!open}>
        {open && <Detail storeId={storeId} row={row} />}
      </div>
    </li>
  )
}

function StoreProducts({ store }: { store: Store }) {
  const { t } = useTranslation()
  const runs = useAcQuery<{ runs: RunRow[] }>(reads.launchRuns(store.id), {
    refetchMs: 30_000,
  })
  const packages = useAcQuery<{ packages: PackageRow[] }>(
    reads.launchPackages(store.id),
    { refetchMs: 30_000 }
  )
  const events = useAcQuery<{ events: EventRow[] }>(
    reads.launchEvents(store.id),
    { refetchMs: 30_000 }
  )
  // Catalogue position of the shown candidates; the stack lets "previous" go back.
  const [offsets, setOffsets] = useState<number[]>([0])
  const cands = useAcQuery<{
    candidates: CandidateRow[]
    next_offset: number | null
  }>(reads.launchCandidates(store.id, offsets[offsets.length - 1]), {
    refetchMs: 30_000,
  })
  const rows = deriveRows(
    runs.data?.runs ?? [],
    packages.data?.packages ?? [],
    events.data?.events ?? [],
    cands.data?.candidates ?? []
  )
  const failed = [runs, packages, events, cands].find((q) => q.error)
  const q = {
    isLoading:
      runs.isLoading ||
      packages.isLoading ||
      events.isLoading ||
      cands.isLoading,
    error: failed?.error ?? null,
    dataUpdatedAt: Math.min(
      runs.dataUpdatedAt,
      packages.dataUpdatedAt,
      events.dataUpdatedAt,
      cands.dataUpdatedAt
    ),
    refetch: () => {
      void runs.refetch()
      void packages.refetch()
      void events.refetch()
      void cands.refetch()
    },
  }
  return (
    <Section title={t("acControl.launch.products")}>
      <div className="flex flex-wrap gap-2">
        <Badge size="2xsmall" color="grey">
          {store.market.toUpperCase()}
        </Badge>
        <Badge
          size="2xsmall"
          color={store.publication_enabled ? "green" : "orange"}
        >
          {store.publication_enabled
            ? t("acControl.launch.switchOn")
            : t("acControl.launch.switchOff")}
        </Badge>
        {store.restart_required && (
          <Badge size="2xsmall" color="orange">
            {t("acControl.launch.restartRequired")}
          </Badge>
        )}
      </div>
      <Text size="xsmall" className="text-ui-fg-muted">
        {t("acControl.launch.note")}
      </Text>
      <QueryState query={q} empty={rows.length === 0}>
        <ul className="flex flex-col gap-3">
          {rows.map((r) => (
            <ProductRow key={r.link_id} storeId={store.id} row={r} />
          ))}
        </ul>
      </QueryState>
      {(offsets.length > 1 || cands.data?.next_offset != null) && (
        <div className="flex items-center gap-2">
          <Button
            size="small"
            variant="secondary"
            disabled={offsets.length < 2}
            onClick={() => setOffsets((o) => o.slice(0, -1))}
          >
            {t("acControl.launch.prevCandidates")}
          </Button>
          <Button
            size="small"
            variant="secondary"
            disabled={cands.data?.next_offset == null}
            onClick={() =>
              setOffsets((o) =>
                cands.data?.next_offset != null
                  ? [...o, cands.data.next_offset]
                  : o
              )
            }
          >
            {t("acControl.launch.nextCandidates")}
          </Button>
        </div>
      )}
    </Section>
  )
}

const LaunchPage = () => {
  const { t } = useTranslation()
  const pickerId = useId()
  const stores = useAcQuery<{ stores: Store[] }>(reads.stores())
  const [chosen, setChosen] = useState<string>("")
  const list = stores.data?.stores ?? []
  useEffect(() => {
    if (!chosen && list.length) setChosen(list[0].id)
  }, [chosen, list])
  const store = list.find((s) => s.id === chosen)
  return (
    <CcShell page="launch" scoped={false}>
      <Section
        title={t("acControl.launch.store")}
        actions={
          <span className="inline-flex items-center gap-2">
            <label
              htmlFor={pickerId}
              className="txt-compact-small text-ui-fg-subtle"
            >
              {t("acControl.launch.store")}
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
        <QueryState query={stores} empty={list.length === 0}>
          {null}
        </QueryState>
      </Section>
      {store && <StoreProducts key={store.id} store={store} />}
    </CcShell>
  )
}

export default LaunchPage
