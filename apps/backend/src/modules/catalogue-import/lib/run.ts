import { createHash, randomUUID } from "node:crypto"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
import {
  applyCreate,
  applyUpdate,
  ensureCategories,
  type ApplyContext,
} from "./apply"
import {
  detectFormat,
  FeedParseError,
  parseFeed,
  type FatalError,
} from "./parse"
import { planProduct, type PlanFlags, type PlanRecord } from "./plan"
import { countRecords, type ImportReport } from "./report"
import {
  ImportSetupError,
  ImportTargetStoreChannelError,
  isStoreLinkedProduct,
  loadState,
  resolveTargets,
} from "./state"
import { parseImageHosts, validateFeed } from "./validate"
import type { ImportProfile } from "./schema"
import { CATALOGUE_IMPORT_MODULE } from "../index"
import { imageMirrorFor } from "../../../lib/image-mirror"

/**
 * Orchestrates one import run (catalogue-import.md section 6): parse,
 * validate, load fresh state, plan, and on apply write product by product
 * under a per-source lock. Every run is stored with its report.
 */

export type ImportRequest = {
  content: string
  format?: string
  filename?: string
  apply?: boolean
  confirm_updates?: boolean
  publish?: boolean
  /**
   * Programmatic only (the admin route and CLI never set it): `supplier` is
   * the supplier-pipeline profile of section 10. It never publishes.
   */
  profile?: ImportProfile
  /** Supplier sync run that started this import (run linkage, section 10). */
  sync_run_id?: string
}

/** Lock lease; renewed before every product, so only a stalled run loses it. */
export const LOCK_TTL_SECONDS = 300
export const lockKey = (sourceId: string) => `catalogue-import:${sourceId}`

type Logger = {
  info(m: string): void
  warn(m: string): void
  error(m: string): void
}

/** Lock held by another owner (Redis: MedusaError CONFLICT; in-memory: message). */
export function isContention(e: unknown): boolean {
  if (e instanceof MedusaError && e.type === MedusaError.Types.CONFLICT)
    return true
  return e instanceof Error && /^Failed to acquire lock/.test(e.message)
}

/** Short, safe failure text: never a stack, path, SQL or input value. */
export function safeFailure(e: unknown): string {
  if (e instanceof MedusaError) return `medusa_${e.type}`.toLowerCase()
  if (e instanceof Error && /^[A-Za-z]+Error$/.test(e.name))
    return `unexpected_${e.name}`.toLowerCase()
  return "unexpected_error"
}

export async function runImport(
  container: MedusaContainer,
  req: ImportRequest,
  env: NodeJS.ProcessEnv = process.env
): Promise<ImportReport> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const runs = container.resolve(CATALOGUE_IMPORT_MODULE) as any
  const supplier = req.profile === "supplier"
  const flags: PlanFlags = {
    confirm_updates: !!req.confirm_updates,
    // Supplier catalogue runs never publish (supplier-pipeline.md 7.2).
    publish: !!req.publish && !supplier,
  }
  const mode = req.apply ? "apply" : "preview"
  const started = new Date()
  const report: ImportReport = {
    id: "",
    source_id: "unknown",
    mode,
    status: "completed",
    started_at: started.toISOString(),
    finished_at: "",
    file_sha256: createHash("sha256")
      .update(typeof req.content === "string" ? req.content : "", "utf8")
      .digest("hex"),
    format: null,
    flags,
    fatal: null,
    categories_created: 0,
    counts: {},
    records: [],
    ...(supplier ? { profile: "supplier" as const } : {}),
    ...(req.sync_run_id ? { sync_run_id: req.sync_run_id } : {}),
  }
  const owner = randomUUID()
  let locked = false
  const locking = container.resolve(Modules.LOCKING)
  const fail = (fatal: FatalError) => {
    report.status = "failed"
    report.fatal = fatal
  }

  try {
    const format = detectFormat(req.format, req.filename)
    report.format = format
    const parsed = parseFeed(req.content, format)
    const feed = validateFeed(parsed, {
      imageHosts: parseImageHosts(env.CATALOGUE_IMAGE_HOSTS),
      profile: supplier ? "supplier" : "feed",
    })
    report.source_id = feed.source.id
    const targets = await resolveTargets(container, env)

    if (req.apply) {
      try {
        await locking.acquire(lockKey(feed.source.id), {
          ownerId: owner,
          expire: LOCK_TTL_SECONDS,
        })
        locked = true
      } catch (e) {
        fail(
          isContention(e)
            ? {
                code: "import_in_progress",
                message:
                  "another import of this source is running; try again later",
              }
            : {
                code: "lock_unavailable",
                message:
                  "the import lock could not be taken (locking service unavailable); nothing was written",
              }
        )
      }
    }

    if (!report.fatal) {
      // Fresh state on every run: a preview result is never applied.
      const state = await loadState(container, feed, targets)
      const records: PlanRecord[] = [
        ...feed.invalid.map((i): PlanRecord => ({
          index: i.index,
          external_id: i.external_id,
          action: "invalid",
          result: "blocked",
          changes: [],
          errors: i.errors,
          warnings: [],
        })),
        ...feed.valid.map((vp) =>
          planProduct(feed.source.id, vp, state, flags, { supplier })
        ),
      ].sort((a, b) => a.index - b.index)
      report.records = records

      if (req.apply) {
        const toApply = records.filter((r) => r.result === "would_apply")
        const byIndex = new Map(feed.valid.map((v) => [v.index, v]))
        const cats = toApply
          .map((r) => byIndex.get(r.index)!.product.category)
          .filter(Boolean) as string[]
        const { ids, created } = await ensureCategories(container, cats)
        report.categories_created = created
        const ctx: ApplyContext = {
          container,
          sourceId: feed.source.id,
          targets,
          categoryIds: ids,
          supplier,
          mirror: imageMirrorFor(feed.source.id),
        }
        let lockLost = false
        for (const rec of toApply) {
          const vp = byIndex.get(rec.index)!
          if (!lockLost) {
            // Renew the lease (same owner extends it); a lost lease stops the run.
            try {
              await locking.acquire(lockKey(feed.source.id), {
                ownerId: owner,
                expire: LOCK_TTL_SECONDS,
              })
            } catch {
              lockLost = true
            }
          }
          if (lockLost) {
            rec.result = "failed"
            rec.errors.push({
              external_id: rec.external_id,
              path: "",
              code: "lock_lost",
              message:
                "import lock lost before this product; not applied, re-run the file",
            })
            continue
          }
          try {
            if (rec.action === "create") {
              rec.product_id = await applyCreate(ctx, vp.product, rec)
            } else if (
              await isStoreLinkedProduct(
                ctx.container,
                state.owned.get(vp.product.external_id)!.id
              )
            ) {
              rec.result = "failed"
              rec.errors.push({
                external_id: rec.external_id,
                path: "",
                code: "store_linked_product",
                message:
                  "the product sells in a store; change it through store publication",
              })
              continue
            } else {
              await applyUpdate(
                ctx,
                vp.product,
                state.owned.get(vp.product.external_id)!,
                rec
              )
            }
            rec.result = "applied"
          } catch (e) {
            rec.result = "failed"
            rec.errors.push({
              external_id: rec.external_id,
              path: "",
              code: "apply_failed",
              message: safeFailure(e),
            })
            logger.warn(
              `[catalogue-import] product failed run_owner=${owner} reason=${safeFailure(e)}`
            )
          }
        }
        if (toApply.some((r) => r.result === "failed"))
          report.status = "partial"
      }
    }
  } catch (e) {
    if (e instanceof FeedParseError) fail(e.fatal)
    else if (e instanceof ImportTargetStoreChannelError)
      fail({ code: e.code, message: e.message })
    else if (e instanceof ImportSetupError)
      fail({ code: "setup_missing", message: e.message })
    else {
      fail({ code: "unexpected_error", message: safeFailure(e) })
      logger.error(`[catalogue-import] run failed reason=${safeFailure(e)}`)
    }
  } finally {
    if (locked) {
      await locking
        .release(lockKey(report.source_id), { ownerId: owner })
        .catch(() => undefined)
    }
  }

  report.counts = countRecords(report.records)
  report.finished_at = new Date().toISOString()
  const stored = await runs.createCatalogueImportRuns({
    source_id: report.source_id,
    mode: report.mode,
    status: report.status,
    started_at: started,
    finished_at: new Date(report.finished_at),
    file_sha256: report.file_sha256,
    counts: report.counts,
    report: { ...report, id: undefined },
  })
  report.id = stored.id
  logger.info(
    `[catalogue-import] run=${report.id} mode=${report.mode} status=${report.status} products=${report.counts.products} applied=${report.counts.applied} failed=${report.counts.failed}`
  )
  return report
}

/** Stored report with its id (the stored JSON omits the id). */
export function storedReport(run: any): ImportReport {
  return { ...(run.report as ImportReport), id: run.id }
}
