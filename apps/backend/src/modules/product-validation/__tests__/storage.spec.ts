import type { Context } from "@medusajs/framework/types"
import { moduleIntegrationTestRunner } from "@medusajs/test-utils"
import { CHECKS, type CheckId } from "../../../lib/validation/checks"
import type { CheckResult } from "../../../lib/validation/types"
import { Migration20261211040243 } from "../migrations/Migration20261211040243"
import ValidationAttestation from "../models/validation-attestation"
import ValidationCostInput from "../models/validation-cost-input"
import ValidationResult from "../models/validation-result"
import ValidationRun from "../models/validation-run"
import type ProductValidationModuleService from "../service"

jest.setTimeout(120000)

const result = (check_id: CheckId, over: Partial<CheckResult> = {}) =>
  ({
    check_id,
    stage: CHECKS[check_id].stage,
    mandatory: CHECKS[check_id].mandatory,
    status: "passed",
    evidence: "verified",
    details: { n: 1 },
    message: "ok",
    ...over,
  }) as CheckResult

/** A complete ValidationDependencies; a passing run must store all of it. */
const deps = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  rule_version: "validation-v1",
  link_content_hash: "lch",
  catalogue_hash: "cat",
  price_hash: "price",
  cost_inputs_hash: "ci",
  attestations_hash: "att",
  setup_hash: "s",
  supplier_active: true,
  quarantined: false,
  research_disqualified: false,
  cost_threshold_bp: 500,
  sellable: { v1: true },
  costs: { v1: { currency: "EUR", amount_minor: "100", includes_vat: false } },
  ...over,
})

/** Every check of the catalogue, in catalogue order; a passing run needs all. */
const full = (over: Partial<Record<CheckId, Partial<CheckResult>>> = {}) =>
  (Object.keys(CHECKS) as CheckId[]).map((id) =>
    // Stage 9 passes only on an admin attestation, which is `assumed`.
    result(id, {
      ...(CHECKS[id].stage === 9 ? { evidence: "assumed" } : {}),
      ...over[id],
    })
  )
const FULL_IDS = [...(Object.keys(CHECKS) as CheckId[])].sort(
  (a, b) => CHECKS[a].stage - CHECKS[b].stage || (a < b ? -1 : a > b ? 1 : 0)
)

const finishInput = (results: CheckResult[], status = "passed") =>
  ({
    status,
    input_hash: "hash-1",
    dependencies: deps(),
    results,
  }) as never

const failure = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    return e as { code: string; status: number }
  }
  throw new Error("did not throw")
}

moduleIntegrationTestRunner<ProductValidationModuleService>({
  moduleName: "product_validation",
  resolve: "./src/modules/product-validation",
  moduleModels: [
    ValidationRun,
    ValidationResult,
    ValidationAttestation,
    ValidationCostInput,
  ],
  testSuite: ({ service, MikroOrmWrapper }) => {
    const startInput = (link_id = "link_1") => ({
      link_id,
      product_id: "prod_1",
      store_id: "store_1",
      rule_version: "validation-v1",
    })
    const start = (link_id?: string) => service.startRun(startInput(link_id))
    /** Starts a run of link_1 for another store, or for none. */
    const startFor = (store_id: string | null) =>
      service.startRun({ ...startInput(), store_id })
    /** Starts a run of link_1 inside the caller's transaction. */
    const startIn = (context: Context) =>
      service.startRun(startInput(), context)
    const sql = (q: string, params: unknown[] = []) =>
      MikroOrmWrapper.forkManager().execute(q, params)

    describe("product_validation storage", () => {
      describe("disabled writers", () => {
        it.each([
          "createValidationRuns",
          "updateValidationRuns",
          "deleteValidationRuns",
          "softDeleteValidationRuns",
          "restoreValidationRuns",
          "createValidationResults",
          "updateValidationResults",
          "deleteValidationResults",
          "softDeleteValidationResults",
          "restoreValidationResults",
          "createValidationAttestations",
          "updateValidationAttestations",
          "deleteValidationAttestations",
          "softDeleteValidationAttestations",
          "restoreValidationAttestations",
          "createValidationCostInputs",
          "updateValidationCostInputs",
          "deleteValidationCostInputs",
          "softDeleteValidationCostInputs",
          "restoreValidationCostInputs",
        ])("%s throws write_forbidden", async (name) => {
          const e = await failure((service as any)[name]({}))
          expect(e).toMatchObject({ code: "write_forbidden" })
        })

        it("keeps reads available", async () => {
          await start()
          expect(await (service as any).listValidationRuns()).toHaveLength(1)
        })
      })

      describe("runs", () => {
        it("starts a pending run", async () => {
          const run = await start()
          expect(run).toMatchObject({
            link_id: "link_1",
            product_id: "prod_1",
            store_id: "store_1",
            rule_version: "validation-v1",
            status: "pending",
            effective_status: "pending",
            finished_at: null,
            expired_at: null,
          })
          expect(run.id).toMatch(/^vrun_/)
        })

        it("rejects bad input with 400", async () => {
          expect(
            await failure(
              service.startRun({
                link_id: "",
                product_id: "p",
                rule_version: "v",
              })
            )
          ).toMatchObject({ code: "invalid_request", status: 400 })
        })

        it("finishes a run and stores results in one go", async () => {
          const run = await start()
          const done = await service.finishRun(
            run.id,
            finishInput(full().reverse())
          )
          expect(done).toMatchObject({
            status: "passed",
            effective_status: "passed",
            input_hash: "hash-1",
            dependencies: { sellable: { v1: true } },
          })
          expect(done.finished_at).toBeInstanceOf(Date)
          const got = await service.getRun(run.id)
          expect(got.results.map((r) => r.check_id)).toEqual(FULL_IDS)
          expect(got.results[0]).toMatchObject({
            stage: 1,
            mandatory: true,
            status: "passed",
            evidence: "verified",
            details: { n: 1 },
            message: "ok",
          })
        })

        it("refuses an unknown run with 404", async () => {
          expect(
            await failure(
              service.finishRun("vrun_missing", finishInput(full()))
            )
          ).toMatchObject({ code: "run_not_found", status: 404 })
          expect(await failure(service.getRun("vrun_missing"))).toMatchObject({
            status: 404,
          })
        })

        it("refuses a second finish with 409 and keeps the first", async () => {
          const run = await start()
          await service.finishRun(run.id, finishInput(full()))
          const e = await failure(
            service.finishRun(
              run.id,
              finishInput([result("supplier.active")], "failed")
            )
          )
          expect(e).toMatchObject({ code: "run_already_finished", status: 409 })
          const got = await service.getRun(run.id)
          expect(got.status).toBe("passed")
          expect(got.results.map((r) => r.check_id)).toEqual(FULL_IDS)
        })

        it("lets exactly one of two concurrent finishes win", async () => {
          const run = await start()
          const outcomes = await Promise.allSettled([
            service.finishRun(run.id, finishInput(full())),
            service.finishRun(
              run.id,
              finishInput([result("supplier.active")], "failed")
            ),
          ])
          expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(
            1
          )
          const lost = outcomes.find((o) => o.status === "rejected") as
            PromiseRejectedResult | undefined
          expect(lost?.reason).toMatchObject({ status: 409 })
          const won = outcomes.find(
            (o) => o.status === "fulfilled"
          ) as PromiseFulfilledResult<{ status: string }>
          expect((await service.getRun(run.id)).results).toHaveLength(
            won.value.status === "passed" ? FULL_IDS.length : 1
          )
        })

        it.each(["pending", "expired"])(
          "refuses status %s and writes nothing",
          async (status) => {
            const run = await start()
            expect(
              await failure(
                service.finishRun(
                  run.id,
                  finishInput([result("data.not_quarantined")], status)
                )
              )
            ).toMatchObject({ status: 400 })
            const got = await service.getRun(run.id)
            expect(got.status).toBe("pending")
            expect(got.results).toHaveLength(0)
          }
        )

        it("refuses duplicate check IDs and writes nothing", async () => {
          const run = await start()
          expect(
            await failure(
              service.finishRun(
                run.id,
                finishInput([
                  result("data.not_quarantined"),
                  result("data.not_quarantined"),
                ])
              )
            )
          ).toMatchObject({ code: "duplicate_check", status: 400 })
          expect((await service.getRun(run.id)).results).toHaveLength(0)
        })

        it("rolls back results when a later write fails (one transaction)", async () => {
          const run = await start()
          // jsonb cannot hold \u0000: the second insert fails after the first.
          const e = await failure(
            service.finishRun(
              run.id,
              finishInput(
                full({ "supplier.active": { details: { x: "\u0000" } } })
              )
            )
          )
          expect(e).toBeDefined()
          const got = await service.getRun(run.id)
          expect(got).toMatchObject({ status: "pending", finished_at: null })
          expect(got.results).toHaveLength(0)
          // The run can still be finished afterwards.
          await service.finishRun(run.id, finishInput(full()))
        })

        it("refuses a status the results cannot support and writes nothing", async () => {
          const run = await start()
          for (const input of [
            finishInput([result("data.not_quarantined")]),
            finishInput(full({ "supplier.active": { status: "blocked" } })),
            finishInput(
              full({ "supplier.health": { status: "passed_with_warnings" } })
            ),
            finishInput(
              full({ "supplier.active": { evidence: "ai_suggested" } }),
              "failed"
            ),
          ])
            expect(
              await failure(service.finishRun(run.id, input))
            ).toMatchObject({
              code: "status_not_supported_by_results",
              status: 400,
            })
          const got = await service.getRun(run.id)
          expect(got).toMatchObject({ status: "pending", finished_at: null })
          expect(got.results).toHaveLength(0)
          await service.finishRun(run.id, finishInput(full()))
        })

        it("enforces one result per check in the database too", async () => {
          const run = await start()
          const row = (id: string) =>
            sql(
              `insert into "validation_result" ("id","run_id","check_id","stage","mandatory","status","evidence","details","message") values (?, ?, 'a.b', 1, true, 'passed', 'verified', '{}'::jsonb, 'm')`,
              [id, run.id]
            )
          await row("vres_1")
          await expect(row("vres_2")).rejects.toThrow()
        })
      })

      describe("ordering of runs per link", () => {
        it("refuses an older run finishing after a later one started", async () => {
          const a = await start()
          const b = await start()
          expect(b.started_at.getTime()).toBeGreaterThan(a.started_at.getTime())
          await service.finishRun(b.id, finishInput(full(), "failed"))
          expect(
            await failure(service.finishRun(a.id, finishInput(full())))
          ).toMatchObject({ code: "run_superseded", status: 409 })
          const got = await service.getRun(a.id)
          expect(got).toMatchObject({ status: "pending", finished_at: null })
          expect(got.results).toHaveLength(0)
          expect(
            (await service.latestFinishedRun("link_1", "store_1"))?.id
          ).toBe(b.id)
        })

        it("refuses it even when the later run is still pending", async () => {
          const a = await start()
          await start()
          expect(
            await failure(service.finishRun(a.id, finishInput(full())))
          ).toMatchObject({ code: "run_superseded", status: 409 })
        })

        it("does not let another link supersede a run", async () => {
          const a = await start("link_1")
          await start("link_2")
          await service.finishRun(a.id, finishInput(full()))
        })

        // `held` runs in an open transaction that has done its writes and still
        // holds the link lock. `rival` starts meanwhile; the transaction commits
        // only once the rival waits for a lock or has (wrongly) finished.
        const race = async <H, R>(
          held: (context: Context) => Promise<H>,
          rival: () => Promise<R>
        ) => {
          let rivalDone = false
          let outcome!: Promise<PromiseSettledResult<R>>
          const first = await MikroOrmWrapper.forkManager().transactional(
            async (em) => {
              const value = await held({ transactionManager: em } as Context)
              outcome = Promise.allSettled([rival()]).then(([o]) => {
                rivalDone = true
                return o
              })
              const deadline = Date.now() + 10_000
              while (!rivalDone) {
                const waiting = await sql(
                  `select 1 from pg_locks where locktype = 'advisory' and not granted
                     and database = (select oid from pg_database where datname = current_database())`
                )
                if (waiting.length) break
                if (Date.now() > deadline)
                  throw new Error("the rival neither waited nor finished")
                await new Promise((r) => setTimeout(r, 10))
              }
              return value
            }
          )
          return { first, rival: await outcome }
        }

        it("lets only the latest of concurrent finishes win", async () => {
          const a = await start()
          const { first: b, rival } = await race(
            async (context) => {
              const later = await startIn(context)
              return service.finishRun(
                later.id,
                finishInput(full(), "failed"),
                context
              )
            },
            () => service.finishRun(a.id, finishInput(full()))
          )
          expect(rival).toMatchObject({
            status: "rejected",
            reason: { code: "run_superseded", status: 409 },
          })
          expect(await service.getRun(a.id)).toMatchObject({
            status: "pending",
            results: [],
          })
          expect(
            (await service.latestFinishedRun("link_1", "store_1"))?.id
          ).toBe(b.id)
        })

        it("makes a finish wait for a start in progress, which supersedes it", async () => {
          const a = await start()
          const { first: b, rival } = await race(startIn, () =>
            service.finishRun(a.id, finishInput(full()))
          )
          expect(rival).toMatchObject({
            status: "rejected",
            reason: { code: "run_superseded", status: 409 },
          })
          expect(await service.getRun(a.id)).toMatchObject({
            status: "pending",
            results: [],
          })
          expect(await service.getRun(b.id)).toMatchObject({
            status: "pending",
          })
          expect(
            await service.latestFinishedRun("link_1", "store_1")
          ).toBeNull()
        })

        it("makes a start wait for a finish in progress", async () => {
          const a = await start()
          const { first: done, rival } = await race(
            (context) => service.finishRun(a.id, finishInput(full()), context),
            async () => {
              const run = await start()
              // Read at once: the finish must be committed by now.
              return {
                run,
                latest: await service.latestFinishedRun("link_1", "store_1"),
              }
            }
          )
          expect(done.status).toBe("passed")
          expect(rival).toMatchObject({
            status: "fulfilled",
            value: { run: { status: "pending" }, latest: { id: a.id } },
          })
        })

        it("gives concurrent starts distinct, rising started_at values", async () => {
          const runs = await Promise.all(
            Array.from({ length: 10 }, () => start())
          )
          const times = runs.map((r) => r.started_at.getTime())
          expect(new Set(times).size).toBe(10)
          const sorted = [...times].sort((x, y) => x - y)
          expect(sorted[0]).toBeGreaterThan(0)
          const listed = await service.listRuns({ link_id: "link_1" })
          expect(listed.runs[0].started_at.getTime()).toBe(sorted[9])
        })

        it("does not deadlock with starts and finishes running together", async () => {
          const first = await start()
          const settled = await Promise.allSettled([
            ...Array.from({ length: 5 }, () => start()),
            service.finishRun(first.id, finishInput(full())),
            service.expireRun("vrun_none", "x"),
          ])
          expect(
            settled.slice(0, 5).every((o) => o.status === "fulfilled")
          ).toBe(true)
        })

        it("sets finished_at strictly after the link's previous one", async () => {
          const a = await start()
          const doneA = await service.finishRun(a.id, finishInput(full()))
          // Push the previous finish into the future: the next must follow it.
          await sql(
            `update "validation_run" set "finished_at" = ? where id = ?`,
            [new Date(Date.now() + 60_000), a.id]
          )
          const b = await start()
          const doneB = await service.finishRun(b.id, finishInput(full()))
          expect(doneB.finished_at!.getTime()).toBeGreaterThan(
            Date.now() + 59_000
          )
          expect(doneA.finished_at).toBeInstanceOf(Date)
          expect(
            (await service.latestFinishedRun("link_1", "store_1"))?.id
          ).toBe(b.id)
        })
      })

      describe("runs per store (section 7.2)", () => {
        it("lets a later run of another store not supersede a run", async () => {
          const a = await start()
          const b = await startFor("store_2")
          const none = await startFor(null)
          await service.finishRun(b.id, finishInput(full(), "failed"))
          await service.finishRun(none.id, finishInput(full(), "failed"))
          await service.finishRun(a.id, finishInput(full()))
          // A later run of the same store still does.
          const c = await startFor("store_2")
          await startFor("store_2")
          expect(
            await failure(service.finishRun(c.id, finishInput(full())))
          ).toMatchObject({ code: "run_superseded", status: 409 })
        })

        it("reads the newest finished run per link and store", async () => {
          const a = await start()
          await service.finishRun(a.id, finishInput(full()))
          const b = await startFor("store_2")
          await service.finishRun(b.id, finishInput(full(), "failed"))
          const none = await startFor(null)
          await service.finishRun(none.id, finishInput(full()))
          const b2 = await startFor("store_2")
          await service.finishRun(b2.id, finishInput(full()))

          expect(
            (await service.latestFinishedRun("link_1", "store_1"))?.id
          ).toBe(a.id)
          expect(
            (await service.latestFinishedRun("link_1", "store_2"))?.id
          ).toBe(b2.id)
          // No store: only the runs without one (PROMPT-006).
          expect((await service.latestFinishedRun("link_1"))?.id).toBe(none.id)
          expect(
            await service.latestFinishedRun("link_1", "store_3")
          ).toBeNull()
          expect(
            (await service.latestFinishedRunsByStore("link_1")).map((r) => [
              r.store_id,
              r.id,
            ])
          ).toEqual([
            ["store_1", a.id],
            ["store_2", b2.id],
            [null, none.id],
          ])
          expect(await service.latestFinishedRunsByStore("link_2")).toEqual([])
          expect(
            (await service.listRuns({ store_id: "store_2" })).runs.map(
              (r) => r.id
            )
          ).toEqual([b2.id, b.id])
          expect(
            await failure(service.latestFinishedRun("link_1", "bad id!"))
          ).toMatchObject({ status: 400 })
        })
      })

      describe("finish input beyond the results", () => {
        it("refuses incomplete dependencies for a passing run and writes nothing", async () => {
          const run = await start()
          expect(
            await failure(
              service.finishRun(run.id, {
                ...(finishInput(full()) as object),
                dependencies: { rule_version: "validation-v1" },
              } as never)
            )
          ).toMatchObject({ code: "invalid_dependencies", status: 400 })
          const got = await service.getRun(run.id)
          expect(got).toMatchObject({ status: "pending", finished_at: null })
          expect(got.results).toHaveLength(0)
        })

        it("refuses a passing run of another rule version and writes nothing", async () => {
          const run = await start()
          const other = (status: string) =>
            ({
              ...(finishInput(full(), status) as object),
              dependencies: deps({ rule_version: "validation-v2" }),
            }) as never
          for (const status of ["passed", "passed_with_warnings"])
            expect(
              await failure(service.finishRun(run.id, other(status)))
            ).toMatchObject({ code: "invalid_dependencies", status: 400 })
          const got = await service.getRun(run.id)
          expect(got).toMatchObject({ status: "pending", finished_at: null })
          expect(got.results).toHaveLength(0)
          await service.finishRun(run.id, other("failed"))
        })
      })

      describe("expiry", () => {
        const finished = async (link_id = "link_1") => {
          const run = await start(link_id)
          await service.finishRun(run.id, finishInput(full()))
          return run
        }

        it("expires a finished run once and reads it as expired", async () => {
          const run = await finished()
          expect(await service.expireRun(run.id, "cost_changed")).toBe(true)
          expect(await service.expireRun(run.id, "other")).toBe(false)
          const got = await service.getRun(run.id)
          expect(got).toMatchObject({
            status: "passed",
            effective_status: "expired",
            expired_reason: "cost_changed",
          })
          expect(got.expired_at).toBeInstanceOf(Date)
          const again = (await service.getRun(run.id)).expired_at
          await service.expireRun(run.id, "third")
          expect((await service.getRun(run.id)).expired_at).toEqual(again)
        })

        it("changes the run exactly once under concurrent calls", async () => {
          const run = await finished()
          const outcomes = await Promise.all(
            Array.from({ length: 8 }, (_, i) =>
              service.expireRun(run.id, `reason_${i}`)
            )
          )
          expect(outcomes.filter(Boolean)).toHaveLength(1)
          const got = await service.getRun(run.id)
          expect(got.expired_reason).toMatch(/^reason_\d$/)
        })

        it("refuses an unfinished run (409) and an unknown one (404)", async () => {
          const run = await start()
          expect(await failure(service.expireRun(run.id, "x"))).toMatchObject({
            code: "run_not_finished",
            status: 409,
          })
          expect(
            await failure(service.expireRun("vrun_missing", "x"))
          ).toMatchObject({ code: "run_not_found", status: 404 })
          expect(await failure(service.expireRun(run.id, ""))).toMatchObject({
            status: 400,
          })
        })
      })

      describe("reads", () => {
        it("returns the newest finished run per link", async () => {
          expect(
            await service.latestFinishedRun("link_1", "store_1")
          ).toBeNull()
          const a = await start()
          await service.finishRun(a.id, finishInput(full()))
          const pending = await start()
          expect(
            (await service.latestFinishedRun("link_1", "store_1"))?.id
          ).toBe(a.id)
          await service.finishRun(
            pending.id,
            finishInput([result("data.not_quarantined")], "blocked")
          )
          expect(
            (await service.latestFinishedRun("link_1", "store_1"))?.id
          ).toBe(pending.id)
          const other = await start("link_2")
          await service.finishRun(other.id, finishInput(full()))
          expect(
            (await service.latestFinishedRun("link_1", "store_1"))?.id
          ).toBe(pending.id)
          await service.expireRun(pending.id, "x")
          expect(
            (await service.latestFinishedRun("link_1", "store_1"))
              ?.effective_status
          ).toBe("expired")
        })

        it("breaks a finished_at tie by id", async () => {
          const a = await start()
          await service.finishRun(a.id, finishInput(full()))
          const b = await start()
          await service.finishRun(b.id, finishInput(full()))
          await sql(`update "validation_run" set "finished_at" = ?`, [
            new Date("2026-12-01T00:00:00Z"),
          ])
          const expected = [a.id, b.id].sort().pop()
          expect(
            (await service.latestFinishedRun("link_1", "store_1"))?.id
          ).toBe(expected)
        })

        it("lists runs newest first with filters and paging", async () => {
          const a = await start("link_1")
          const b = await start("link_2")
          await service.finishRun(a.id, finishInput(full()))
          await service.expireRun(a.id, "x")
          const all = await service.listRuns()
          expect(all.count).toBe(2)
          expect(all.runs.map((r) => r.id)).toEqual([b.id, a.id])
          expect((await service.listRuns({ link_id: "link_1" })).count).toBe(1)
          expect(
            (await service.listRuns({ status: "expired" })).runs[0].id
          ).toBe(a.id)
          expect((await service.listRuns({ status: "passed" })).count).toBe(0)
          expect(
            (await service.listRuns({ status: "pending" })).runs[0].id
          ).toBe(b.id)
          expect(
            (await service.listRuns({}, { limit: 1, offset: 1 })).runs
          ).toHaveLength(1)
          expect(
            await failure(service.listRuns({ status: "nope" as never }))
          ).toMatchObject({ status: 400 })
        })
      })

      describe("attestations", () => {
        const att = (over: Record<string, unknown> = {}) => ({
          link_id: "link_1",
          kind: "safety" as const,
          decision: "confirmed" as const,
          reason_code: "reviewed_ok",
          catalogue_hash: "cat-1",
          decided_by: "user_1",
          ...over,
        })

        it("returns the newest attestation per kind and catalogue hash", async () => {
          await service.addAttestation(att())
          await service.addAttestation(att({ decision: "rejected" }))
          await service.addAttestation(att({ kind: "legal" }))
          await service.addAttestation(att({ link_id: "link_2", kind: "ip" }))
          const latest = await service.latestAttestations("link_1")
          expect(latest.map((a) => [a.kind, a.decision])).toEqual([
            ["legal", "confirmed"],
            ["safety", "rejected"],
          ])
        })

        it("never lets a decision on another catalogue hash hide one", async () => {
          const on = async (hash: string) =>
            (await service.latestAttestations("link_1"))
              .filter((a) => a.catalogue_hash === hash)
              .map((a) => a.decision)
          // A later confirmation of the old text H1 keeps the H2 rejection.
          await service.addAttestation(
            att({ decision: "rejected", catalogue_hash: "H2" })
          )
          await service.addAttestation(att({ catalogue_hash: "H1" }))
          expect(await service.latestAttestations("link_1")).toHaveLength(2)
          expect(await on("H2")).toEqual(["rejected"])
          expect(await on("H1")).toEqual(["confirmed"])
          // A newer decision on the same hash still replaces the older one.
          await service.addAttestation(att({ catalogue_hash: "H2" }))
          expect(await on("H2")).toEqual(["confirmed"])
        })

        it("returns the rejection again when the text goes back", async () => {
          await service.addAttestation(
            att({ decision: "rejected", catalogue_hash: "H1" })
          )
          await service.addAttestation(att({ catalogue_hash: "H2" }))
          const latest = await service.latestAttestations("link_1")
          expect(latest.map((a) => [a.catalogue_hash, a.decision])).toEqual([
            ["H1", "rejected"],
            ["H2", "confirmed"],
          ])
        })

        it("keeps the latest row distinct even in a tight loop", async () => {
          let last: { id: string; decided_at: Date } | undefined
          for (let i = 0; i < 5; i++) {
            const row = await service.addAttestation(att())
            if (last)
              expect(row.decided_at.getTime()).toBeGreaterThan(
                last.decided_at.getTime()
              )
            last = row
          }
          const latest = await service.latestAttestations("link_1")
          expect(latest.map((a) => a.id)).toEqual([last!.id])
        })

        it("breaks a timestamp tie by id", async () => {
          const at = new Date("2026-12-01T00:00:00Z")
          for (const id of ["vatt_a", "vatt_b"])
            await sql(
              `insert into "validation_attestation" ("id","link_id","kind","decision","reason_code","catalogue_hash","decided_by","decided_at") values (?, 'link_1', 'ip', 'confirmed', 'ok', 'c', 'u', ?)`,
              [id, at]
            )
          expect((await service.latestAttestations("link_1"))[0].id).toBe(
            "vatt_b"
          )
        })

        it("rejects bad input with 400", async () => {
          for (const bad of [
            { kind: "tax" },
            { decision: "maybe" },
            { reason_code: "Free text!" },
            { link_id: "" },
          ])
            expect(
              await failure(service.addAttestation(att(bad) as never))
            ).toMatchObject({ code: "invalid_request", status: 400 })
          expect(await service.latestAttestations("link_1")).toEqual([])
        })
      })

      describe("cost inputs", () => {
        const ship = (over: Record<string, unknown> = {}) => ({
          link_id: "link_1",
          market: "nl" as const,
          kind: "shipping_cost_minor" as const,
          value: "495",
          entered_by: "user_1",
          ...over,
        })
        const fee = (over: Record<string, unknown> = {}) => ({
          link_id: null,
          market: "nl" as const,
          kind: "payment_fee_bp" as const,
          value: "150",
          entered_by: "user_1",
          ...over,
        })

        it("returns the newest row per market and kind", async () => {
          await service.addCostInput(ship())
          await service.addCostInput(ship({ value: "550" }))
          await service.addCostInput(ship({ market: "de", value: "700" }))
          await service.addCostInput(fee())
          await service.addCostInput(fee({ value: "190" }))
          await service.addCostInput(
            fee({ kind: "payment_fee_fixed_minor", value: "25" })
          )
          const rows = await service.latestCostInputs("link_1")
          expect(
            rows.map((r) => [r.market, r.kind, r.value, r.link_id])
          ).toEqual([
            ["de", "shipping_cost_minor", "700", "link_1"],
            ["nl", "payment_fee_bp", "190", null],
            ["nl", "payment_fee_fixed_minor", "25", null],
            ["nl", "shipping_cost_minor", "550", "link_1"],
          ])
        })

        it("scopes shipping to its link and shares fees across links", async () => {
          await service.addCostInput(ship({ link_id: "link_2", value: "999" }))
          await service.addCostInput(fee())
          const rows = await service.latestCostInputs("link_1")
          expect(rows.map((r) => r.kind)).toEqual(["payment_fee_bp"])
          const other = await service.latestCostInputs("link_2")
          expect(other.map((r) => r.kind).sort()).toEqual([
            "payment_fee_bp",
            "shipping_cost_minor",
          ])
        })

        it("breaks a timestamp tie by id", async () => {
          const at = new Date("2026-12-01T00:00:00Z")
          for (const [id, value] of [
            ["vcost_a", "1"],
            ["vcost_b", "2"],
          ])
            await sql(
              `insert into "validation_cost_input" ("id","link_id","market","kind","value","entered_by","entered_at") values (?, null, 'nl', 'payment_fee_bp', ?, 'u', ?)`,
              [id, value, at]
            )
          expect((await service.latestCostInputs("link_1"))[0].value).toBe("2")
        })

        it("rejects shipping without a link, fees with one and bad values", async () => {
          for (const bad of [
            ship({ link_id: null }),
            fee({ link_id: "link_1" }),
            ship({ value: "-1" }),
            ship({ value: "1.5" }),
            ship({ value: "1000000000000" }),
            fee({ value: "10001" }),
            ship({ market: "fr" }),
          ])
            expect(
              await failure(service.addCostInput(bad as never))
            ).toMatchObject({ code: "invalid_request", status: 400 })
          expect(await service.latestCostInputs("link_1")).toEqual([])
        })
      })

      describe("migration", () => {
        const run = async (queries: string[]) => {
          for (const q of queries) await sql(q)
        }
        const tables = async () =>
          (
            await sql(
              `select table_name from information_schema.tables where table_schema = 'public' and table_name like 'validation_%' order by 1`
            )
          ).map((r: any) => r.table_name)
        const queries = async (dir: "up" | "down") => {
          const m = new Migration20261211040243({} as never, {} as never)
          await m[dir]()
          return m.getQueries() as unknown as string[]
        }
        const expected = [
          "validation_attestation",
          "validation_cost_input",
          "validation_result",
          "validation_run",
        ]

        it("creates the tables, the indexes, then drops them again", async () => {
          await run(await queries("down"))
          expect(await tables()).toEqual([])
          await run(await queries("up"))
          expect(await tables()).toEqual(expected)
          const idx = (
            await sql(
              `select indexname from pg_indexes where schemaname = 'public' and tablename like 'validation_%'`
            )
          ).map((r: any) => r.indexname)
          for (const name of [
            "IDX_validation_run_link_id_finished_at",
            "IDX_validation_result_run_id_check_id_unique",
            "IDX_validation_attestation_link_id_kind_decided_at",
            "IDX_validation_cost_input_link_id_market_kind_entered_at",
          ])
            expect(idx).toContain(name)
          await run(await queries("down"))
          expect(await tables()).toEqual([])
          await run(await queries("up"))
          expect(await tables()).toEqual(expected)
        })
      })
    })
  },
})
