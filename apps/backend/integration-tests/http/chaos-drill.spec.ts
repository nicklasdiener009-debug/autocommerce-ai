import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import {
  ContainerRegistrationKeys,
  generateJwtToken,
  Modules,
} from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import {
  applyTestEnv,
  FIXTURE_PORT,
  NL_ADDRESS,
  ordersForCart,
  signedEvent,
  TEST_EMAIL,
  TEST_ENV,
  waitFor,
  WEBHOOK_PATH,
} from "../helpers"
import { StripeFixtureServer } from "../fixtures/stripe-fixture-server"
import { SupplierTestServer, acmeCatalogue } from "../fixtures/supplier-server"
import { seedDemo, type SeedResult } from "../../src/scripts/seed-demo"
import { acmeTestSupplier } from "../../src/lib/supplier/connectors/examples/acme-test"
import { supplierSourceId } from "../../src/lib/supplier/source-id"
import { SUPPLIER_MODULE } from "../../src/modules/supplier"
import {
  SUPPORT_CHANNELS,
  SUPPORT_LANGUAGES,
} from "../../src/lib/support/types"

/**
 * B136-08 crash-recovery (chaos) drill. The whole backend runs as one child
 * process (fixtures/chaos-child.ts, "shared" mode: routes plus event, workflow
 * and job workers) against real Postgres and Redis; Stripe and the supplier
 * are local FIXTURES. Each scenario kills the child with SIGKILL in the middle
 * of a money or stock operation, starts a fresh child and checks that nothing
 * was lost or duplicated: orders per cart, captures per order, refunds at the
 * "bank" and in Medusa, finance ledger entries, stock reservations.
 *
 * Crash points are made deterministic in two ways: a FIXTURE hook that kills
 * the child while it waits for Stripe, or a table lock held by the test so the
 * child blocks inside its write, then the kill. Where recovery needs time to
 * pass (a 300 s lock lease, a 60 s grace), the drill fast-forwards it and says
 * so in the report. Results go to CHAOS_REPORT (JSON), which
 * scripts/org/chaos_drill.py turns into a PASS/FAIL table.
 *
 * The in-test app runs as "server" so only the child consumes queued events.
 */

applyTestEnv()
process.env.MEDUSA_WORKER_MODE = "server"
process.env.POST_PURCHASE_ADMIN_RATE_LIMIT = "10000"
process.env.SUPPLIER_ADMIN_RATE_LIMIT = "10000"
process.env.CATALOGUE_IMPORT_RATE_LIMIT = "10000"
process.env.REFUND_RECONCILE_SETTLE_MS = "0"
process.env.SUPPLIER_TEST_ALLOW_LOCALHOST = "1"
process.env.CATALOGUE_IMAGE_HOSTS = "img.example.test"
process.env.SUPPLIER_ACME_TEST__API_KEY = "fixture-only-secret"
jest.setTimeout(15 * 60 * 1000)

const CHILD = path.join(__dirname, "../fixtures/chaos-child.ts")
const CHILD_PORT = 9300 + Number(process.env.JEST_WORKER_ID ?? 1)
const REPORT =
  process.env.CHAOS_REPORT ?? "/tmp/ac-chaos/chaos-drill-report.json"
const SUPPLIER_ID = "acme-test"
/** BullMQ stalled-job recovery is about 30 s lock + 30 s check interval. */
const QUEUE_RECOVERY_MS = Number(process.env.CHAOS_QUEUE_RECOVERY_MS ?? 120_000)

type Check = { name: string; ok: boolean; detail?: string }
type Scenario = {
  id: string
  crash_point: string
  recovery: string
  checks: Check[]
  notes: string[]
  seconds: number
}
const results: Scenario[] = []

const stripe = new StripeFixtureServer()
const supplier = new SupplierTestServer()

beforeAll(async () => {
  await stripe.start(FIXTURE_PORT)
  await supplier.start()
})
afterAll(async () => {
  await stripe.stop()
  await supplier.stop()
  mkdirSync(path.dirname(REPORT), { recursive: true })
  writeFileSync(REPORT, JSON.stringify({ scenarios: results }, null, 2))
})

type Child = {
  proc: ChildProcessWithoutNullStreams
  url: string
  out: () => string
  exited: Promise<number | null>
}

medusaIntegrationTestRunner({
  testSuite: ({ getContainer, dbConfig }) => {
    let container: MedusaContainer
    let seed: SeedResult
    let adminAuth: string
    let child: Child | null = null
    let childSeq = 0
    let pg: any

    async function startChild(extra: Record<string, string> = {}) {
      const proc = spawn(
        process.execPath,
        ["-r", "ts-node/register/transpile-only", CHILD, String(CHILD_PORT)],
        {
          cwd: path.join(__dirname, "../.."),
          env: {
            ...process.env,
            DATABASE_URL: dbConfig.clientUrl,
            MEDUSA_WORKER_MODE: "shared",
            DISABLE_MEDUSA_ADMIN: "true",
            TS_NODE_TRANSPILE_ONLY: "true",
            NODE_OPTIONS: "",
            ...extra,
          },
          stdio: ["pipe", "pipe", "pipe"],
        }
      )
      let out = ""
      let err = ""
      // Full child logs stay on disk for diagnosis (never in the report).
      mkdirSync(path.dirname(REPORT), { recursive: true })
      const log = createWriteStream(
        path.join(path.dirname(REPORT), `child-${++childSeq}.log`)
      )
      proc.stdout.on("data", (d) => {
        out += d
        log.write(d)
      })
      proc.stderr.on("data", (d) => {
        err += d
        log.write(d)
      })
      const exited = new Promise<number | null>((r) =>
        proc.once("exit", (code) => {
          log.end()
          r(code)
        })
      )
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          proc.kill("SIGKILL")
          reject(new Error(`chaos child not ready: ${err.slice(-2000)}`))
        }, 180_000)
        proc.stdout.on("data", () => {
          if (out.includes(`ready ${CHILD_PORT}\n`)) {
            clearTimeout(timer)
            resolve()
          }
        })
        void exited.then((code) => {
          clearTimeout(timer)
          reject(new Error(`chaos child exited ${code}: ${err.slice(-4000)}`))
        })
      })
      child = {
        proc,
        url: `http://127.0.0.1:${CHILD_PORT}`,
        out: () => out,
        exited,
      }
      return child
    }

    /** kill -9: no shutdown hooks, open transactions die with the socket. */
    async function kill9() {
      const c = child
      child = null
      if (!c || c.proc.exitCode !== null) return
      c.proc.kill("SIGKILL")
      await c.exited
    }

    async function call(
      method: "GET" | "POST",
      route: string,
      body?: unknown,
      headers: Record<string, string> = {}
    ): Promise<{ status: number; data: any }> {
      if (!child) throw new Error("no child running")
      const res = await fetch(`${child.url}${route}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        body:
          body === undefined
            ? undefined
            : typeof body === "string"
              ? body
              : JSON.stringify(body),
      })
      const text = await res.text()
      let data: any = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = text
      }
      return { status: res.status, data }
    }
    const store = (m: "GET" | "POST", r: string, b?: unknown) =>
      call(m, r, b, { "x-publishable-api-key": seed.publishable_key })
    const admin = (m: "GET" | "POST", r: string, b?: unknown) =>
      call(m, r, b, { authorization: `Bearer ${adminAuth}` })
    const deliver = (payload: string, header: string) =>
      call("POST", WEBHOOK_PATH, payload, { "stripe-signature": header })

    async function runJob(name: string, timeoutMs = 60_000) {
      if (!child) throw new Error("no child running")
      const c = child
      const before = c.out().length
      c.proc.stdin.write(`job ${name}\n`)
      return waitFor(
        async () => {
          const tail = c.out().slice(before)
          const m = tail.match(new RegExp(`job-(done|failed) ${name}[^\\n]*`))
          return m ? m[0] : null
        },
        { timeoutMs, intervalMs: 100 }
      )
    }

    /**
     * Holds an exclusive-for-writes lock on `table` so the child blocks inside
     * its write; resolves once a child backend waits on it. Returns release().
     */
    async function lockTable(table: string) {
      const trx = await pg.transaction()
      await trx.raw(`lock table "${table}" in share row exclusive mode`)
      return {
        waiter: () =>
          waitFor(
            async () => {
              const r = await pg.raw(
                `select pid, left(query, 200) as q from pg_stat_activity
                 where datname = current_database() and wait_event_type = 'Lock'
                   and pid <> pg_backend_pid()`
              )
              return r.rows.length ? r.rows : null
            },
            { timeoutMs: 60_000, intervalMs: 50 }
          ),
        release: () => trx.rollback().catch(() => undefined),
      }
    }

    // ---------- shop helpers (all through the child's real routes) ----------

    async function variantId(sku: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "product_variant",
        fields: ["id"],
        filters: { sku },
      })
      return data[0].id as string
    }

    async function readyCart(sku = "DEMO-MUG-STD", quantity = 1) {
      const c = await store("POST", "/store/carts", {
        region_id: seed.region_ids.nl,
      })
      expect(c.status).toBe(200)
      const cartId = c.data.cart.id as string
      const add = await store("POST", `/store/carts/${cartId}/line-items`, {
        variant_id: await variantId(sku),
        quantity,
      })
      expect(add.status).toBe(200)
      const upd = await store("POST", `/store/carts/${cartId}`, {
        email: TEST_EMAIL,
        shipping_address: NL_ADDRESS,
        billing_address: NL_ADDRESS,
      })
      expect(upd.status).toBe(200)
      const opts = await store(
        "GET",
        `/store/shipping-options?cart_id=${cartId}`
      )
      expect(opts.status).toBe(200)
      const sm = await store(
        "POST",
        `/store/carts/${cartId}/shipping-methods`,
        {
          option_id: opts.data.shipping_options[0].id,
        }
      )
      expect(sm.status).toBe(200)
      return cartId
    }

    async function startCheckout(cartId: string) {
      let r = await store("POST", `/store/ac/checkout/${cartId}/start`)
      // D-045: the first start may answer "total changed" once shipping is in.
      if (r.status === 409)
        r = await store("POST", `/store/ac/checkout/${cartId}/start`)
      return r
    }

    async function currentSession(cartId: string) {
      const query = container.resolve(ContainerRegistrationKeys.QUERY)
      const { data } = await query.graph({
        entity: "cart",
        fields: [
          "completed_at",
          "payment_collection.payment_sessions.id",
          "payment_collection.payment_sessions.data",
        ],
        filters: { id: cartId },
      })
      return data[0] as any
    }

    async function orderIdForCart(cartId: string) {
      const rows = await ordersForCart(container, cartId)
      return rows.length === 1 ? (rows[0].order_id as string) : null
    }

    // ---------- invariants (whole database, after every scenario) ----------

    async function invariants(): Promise<Check[]> {
      const q = async (sql: string) => (await pg.raw(sql)).rows as any[]
      const checks: Check[] = []
      const none = (name: string, rows: any[]) =>
        checks.push({
          name,
          ok: rows.length === 0,
          detail: rows.length ? JSON.stringify(rows.slice(0, 3)) : undefined,
        })
      none(
        "one order per cart",
        await q(`select cart_id, count(*) n from order_cart where deleted_at is null
                 group by cart_id having count(*) > 1`)
      )
      none(
        "at most one captured payment per order",
        await q(`select opc.order_id, count(*) n from order_payment_collection opc
                 join payment p on p.payment_collection_id = opc.payment_collection_id
                 where opc.deleted_at is null and p.deleted_at is null and p.captured_at is not null
                 group by opc.order_id having count(*) > 1`)
      )
      none(
        "captures never exceed the payment",
        await q(`select p.id, p.amount, sum(c.amount) captured from payment p
                 join capture c on c.payment_id = p.id and c.deleted_at is null
                 group by p.id, p.amount having sum(c.amount) > p.amount`)
      )
      none(
        "Medusa refunds never exceed captures",
        await q(`select p.id from payment p
                 where coalesce((select sum(amount) from refund r where r.payment_id = p.id and r.deleted_at is null), 0)
                     > coalesce((select sum(amount) from capture c where c.payment_id = p.id and c.deleted_at is null), 0)`)
      )
      none(
        "one ledger entry per kind and refund request",
        await q(`select kind, refund_request_id, count(*) n from financial_entry
                 where refund_request_id is not null and corrects_entry_id is null and deleted_at is null
                 group by kind, refund_request_id having count(*) > 1`)
      )
      none(
        "one ledger entry per kind, order and source ref",
        await q(`select kind, order_id, source_ref, count(*) n from financial_entry
                 where order_id is not null and corrects_entry_id is null and deleted_at is null
                 group by kind, order_id, source_ref having count(*) > 1`)
      )
      none(
        "reserved stock equals live reservations",
        await q(`select l.inventory_item_id, l.location_id, l.reserved_quantity,
                   coalesce((select sum(r.quantity) from reservation_item r
                     where r.inventory_item_id = l.inventory_item_id and r.location_id = l.location_id
                       and r.deleted_at is null), 0) as live
                 from inventory_level l where l.deleted_at is null
                   and l.reserved_quantity <> coalesce((select sum(r.quantity) from reservation_item r
                     where r.inventory_item_id = l.inventory_item_id and r.location_id = l.location_id
                       and r.deleted_at is null), 0)`)
      )
      none(
        "at most one reservation per order line",
        await q(`select line_item_id, count(*) n from reservation_item
                 where deleted_at is null and line_item_id is not null
                 group by line_item_id having count(*) > 1`)
      )
      // The "bank" side: no payment intent refunded beyond its amount.
      const over: string[] = []
      const byPi = new Map<string, number>()
      for (const r of stripe.refunds.values()) {
        if (r.status === "succeeded" || r.status === "pending")
          byPi.set(
            r.payment_intent,
            (byPi.get(r.payment_intent) ?? 0) + r.amount
          )
      }
      for (const [pi, sum] of byPi) {
        const amount = stripe.paymentIntents.get(pi)?.amount ?? 0
        if (sum > amount) over.push(`${pi}:${sum}>${amount}`)
      }
      checks.push({
        name: "Stripe FIXTURE refunds never exceed the charge",
        ok: over.length === 0,
        detail: over.join(",") || undefined,
      })
      return checks
    }

    async function scenario(
      id: string,
      crash_point: string,
      recovery: string,
      body: (s: Scenario) => Promise<void>
    ) {
      const s: Scenario = {
        id,
        crash_point,
        recovery,
        checks: [],
        notes: [],
        seconds: 0,
      }
      const t0 = Date.now()
      try {
        await body(s)
      } catch (e) {
        s.checks.push({
          name: "scenario ran to the end",
          ok: false,
          detail: e instanceof Error ? e.message.slice(0, 300) : String(e),
        })
      }
      if (!child) {
        try {
          await startChild()
        } catch {
          /* reported by the next scenario */
        }
      }
      s.checks.push(...(await invariants()))
      s.seconds = Math.round((Date.now() - t0) / 1000)
      results.push(s)
      expect(s.checks.filter((c) => !c.ok)).toEqual([])
    }
    const check = (s: Scenario, name: string, ok: boolean, detail?: unknown) =>
      s.checks.push({
        name,
        ok,
        detail:
          detail === undefined
            ? undefined
            : JSON.stringify(detail).slice(0, 300),
      })

    async function payAndWait(cartId: string, csId: string, s: Scenario) {
      const session = stripe.markPaid(csId)
      const ev = signedEvent("checkout.session.completed", session)
      const r = await deliver(ev.payload, ev.header)
      check(s, "webhook acknowledged", r.status === 200, r.status)
      await waitFor(async () => (await orderIdForCart(cartId)) !== null, {
        timeoutMs: 60_000,
      })
      return ev
    }

    beforeAll(async () => {
      container = getContainer()
      pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
      seed = await seedDemo(container)
      const user = await container
        .resolve(Modules.USER)
        .createUsers({ email: "chaos-drill@example.test" })
      const identity = await container
        .resolve(Modules.AUTH)
        .createAuthIdentities({
          provider_identities: [
            { provider: "emailpass", entity_id: "chaos-drill@example.test" },
          ],
          app_metadata: { user_id: user.id },
        })
      adminAuth = generateJwtToken(
        {
          actor_id: user.id,
          actor_type: "user",
          auth_identity_id: identity.id,
          app_metadata: { user_id: user.id },
        },
        { secret: TEST_ENV.JWT_SECRET, expiresIn: "1d" }
      )
      const sup = acmeTestSupplier(supplier.baseUrl, {
        categories: ["test-category"],
      })
      const input: Record<string, unknown> = { ...sup }
      for (const f of [
        "status",
        "health",
        "last_attempted_sync_at",
        "last_successful_sync_at",
      ])
        delete input[f]
      const registry = container.resolve(SUPPLIER_MODULE) as any
      await registry.createSupplier(input)
      // Left "configured" (not schedulable) until C3, so the child's
      // scheduler never imports the catalogue first.
      await startChild({ CHAOS_ALLOW_GOVERNANCE: "1" })
    })

    afterAll(async () => {
      await kill9()
    })

    it("C1 checkout: crash while Stripe creates the Checkout Session", async () => {
      await scenario(
        "C1-checkout",
        "kill -9 while POST /store/ac/checkout/:id/start waits for Stripe session create",
        "restart, customer retries start, pays, webhook",
        async (s) => {
          const cartId = await readyCart()
          stripe.beforeNextCreate = () => kill9()
          const crashed = await startCheckout(cartId).then(
            (r) => `answered ${r.status}`,
            () => "connection lost"
          )
          s.notes.push(`first start: ${crashed}`)
          await startChild({ CHAOS_ALLOW_GOVERNANCE: "1" })
          check(
            s,
            "no order after the crash",
            (await ordersForCart(container, cartId)).length === 0
          )
          // The crashed request still holds the cart lock (Medusa locking-redis
          // lease, 60 s, no longer renewed): the customer retries until it lapses.
          const t = Date.now()
          let again = await startCheckout(cartId)
          const answers = [`${again.status}:${again.data?.code ?? ""}`]
          while (again.status !== 200 && Date.now() - t < 120_000) {
            await new Promise((r) => setTimeout(r, 2000))
            again = await startCheckout(cartId)
            answers.push(`${again.status}:${again.data?.code ?? ""}`)
          }
          s.notes.push(
            `retries until 200: ${[...new Set(answers)].join(",")} in ${Math.round((Date.now() - t) / 1000)} s`
          )
          check(
            s,
            "retry start succeeds once the dead lock lapses",
            again.status === 200,
            again.data?.code ?? again.status
          )
          check(
            s,
            "a retry during the dead lock is not a 500",
            !answers.some((a) => a.startsWith("500")),
            answers[0]
          )
          const cs = (await currentSession(cartId))?.payment_collection
            ?.payment_sessions?.[0]
          const csId = cs?.data?.checkout_session_id
          check(s, "a bound Checkout Session exists", !!csId)
          await payAndWait(cartId, csId, s)
          const orderId = await orderIdForCart(cartId)
          check(s, "exactly one order for the cart", !!orderId)
        }
      )
    })

    it("C2 webhook: crash while the paid webhook completes the cart", async () => {
      await scenario(
        "C2-webhook",
        "kill -9 while the queued payment webhook writes the order (blocked on the order table)",
        "restart; queued job retried (BullMQ stalled-job recovery), then a Stripe redelivery",
        async (s) => {
          const cartId = await readyCart()
          const started = await startCheckout(cartId)
          check(s, "start answers 200", started.status === 200, started.status)
          const csId = (await currentSession(cartId)).payment_collection
            .payment_sessions[0].data.checkout_session_id
          const session = stripe.markPaid(csId)
          const ev = signedEvent("checkout.session.completed", session)
          const lock = await lockTable("order")
          const ack = await deliver(ev.payload, ev.header)
          check(
            s,
            "webhook acknowledged before the crash",
            ack.status === 200,
            ack.status
          )
          let blocked: any[] = []
          try {
            blocked = await lock.waiter()
          } catch {
            s.notes.push("child never reached the order write")
          }
          s.notes.push(
            `blocked statement: ${String(blocked[0]?.q ?? "").slice(0, 80)}`
          )
          await kill9()
          await lock.release()
          check(
            s,
            "no order while the worker is down",
            (await ordersForCart(container, cartId)).length === 0
          )
          const t = Date.now()
          await startChild({ CHAOS_ALLOW_GOVERNANCE: "1" })
          let recovered = false
          try {
            await waitFor(async () => (await orderIdForCart(cartId)) !== null, {
              timeoutMs: QUEUE_RECOVERY_MS,
              intervalMs: 500,
            })
            recovered = true
          } catch {
            /* reported below */
          }
          s.notes.push(
            recovered
              ? `order made by the retried queue job after ${Math.round((Date.now() - t) / 1000)} s`
              : `queue job not retried within ${QUEUE_RECOVERY_MS / 1000} s`
          )
          check(
            s,
            "the acknowledged webhook is not lost (order without redelivery)",
            recovered
          )
          // Stripe retries any delivery it did not see acknowledged; a redelivery
          // of an acknowledged event must stay harmless.
          const again = await deliver(ev.payload, ev.header)
          check(
            s,
            "redelivery acknowledged",
            again.status === 200,
            again.status
          )
          await waitFor(async () => (await orderIdForCart(cartId)) !== null, {
            timeoutMs: 60_000,
          }).catch(() => undefined)
          await new Promise((r) => setTimeout(r, 2000))
          check(
            s,
            "exactly one order after recovery and redelivery",
            (await ordersForCart(container, cartId)).length === 1
          )
        }
      )
    })

    it("C3 supplier sync: crash while a page is applied", async () => {
      await scenario(
        "C3-supplier-sync",
        "kill -9 while a full_import run writes products (blocked on the product table)",
        "restart; lease expiry and 60 s grace fast-forwarded; scheduler marks the run abandoned; rerun",
        async (s) => {
          supplier.reset()
          supplier.requireHeader = {
            name: "X-Api-Key",
            value: "fixture-only-secret",
          }
          supplier.products = acmeCatalogue(6)
          await (container.resolve(SUPPLIER_MODULE) as any).setStatus(
            SUPPLIER_ID,
            "active"
          )
          const lock = await lockTable("product")
          const r = await admin(
            "POST",
            `/admin/ac/suppliers/${SUPPLIER_ID}/sync`,
            { kind: "full_import" }
          )
          check(s, "sync accepted", r.status === 202, r.status)
          const runId = r.data?.run?.id
          try {
            await lock.waiter()
          } catch {
            s.notes.push("child never reached the product write")
          }
          await kill9()
          await lock.release()
          await startChild({ CHAOS_ALLOW_GOVERNANCE: "1" })
          const busy = await admin(
            "POST",
            `/admin/ac/suppliers/${SUPPLIER_ID}/sync`,
            { kind: "full_import" }
          )
          s.notes.push(
            `sync right after restart: ${busy.status} ${busy.data?.code ?? ""}`
          )
          check(
            s,
            "no second run while the dead run's lease is live",
            busy.status === 409,
            busy.data?.code
          )
          // Fast-forward: the 300 s lease and the 60 s abandon grace.
          const redis = await import("ioredis").then(
            (m: any) =>
              new (m.default ?? m)(
                process.env.REDIS_URL ?? "redis://localhost:6379"
              )
          )
          // The crashed run held two leases: the sync lock and the catalogue
          // import lock of its source (both 300 s).
          const keys: string[] = [
            ...(await redis.keys(`*supplier-sync:${SUPPLIER_ID}:*`)),
            ...(await redis.keys(
              `*catalogue-import:${supplierSourceId(SUPPLIER_ID)}*`
            )),
          ]
          for (const k of keys) await redis.pexpire(k, 1)
          await redis.quit()
          s.notes.push(`lease keys fast-forwarded: ${keys.length}`)
          await pg
            .raw(
              `update supplier_sync_run set started_at = started_at - interval '10 minutes' where id = ?`,
              [runId]
            )
            .catch((e: Error) =>
              s.notes.push(`backdate failed: ${e.message.slice(0, 80)}`)
            )
          await new Promise((res) => setTimeout(res, 50))
          s.notes.push(`scheduler: ${await runJob("supplier-sync-scheduler")}`)
          const old = await admin("GET", `/admin/ac/suppliers/runs/${runId}`)
          check(
            s,
            "crashed run is marked failed (abandoned), not left running",
            old.data?.run?.status !== "running",
            old.data?.run?.status
          )
          let final: any = null
          for (let i = 0; i < 600 && !final; i++) {
            const go = await admin(
              "POST",
              `/admin/ac/suppliers/${SUPPLIER_ID}/sync`,
              { kind: "full_import" }
            )
            if (go.status === 409) {
              await new Promise((res) => setTimeout(res, 200))
              continue
            }
            for (let j = 0; j < 600; j++) {
              const rep = await admin(
                "GET",
                `/admin/ac/suppliers/runs/${go.data.run.id}`
              )
              if (rep.data?.run?.status !== "running") {
                final = rep.data.run
                break
              }
              await new Promise((res) => setTimeout(res, 100))
            }
          }
          check(s, "rerun succeeds", final?.status === "succeeded", {
            status: final?.status,
            errors: final?.error_summary,
            counts: final?.counts,
          })
          const imp = (
            await pg.raw(
              `select status, counts->>'applied' applied, report->'fatal'->>'code' fatal from catalogue_import_run order by created_at desc limit 2`
            )
          ).rows
          s.notes.push(`catalogue import runs: ${JSON.stringify(imp)}`)
          const source = supplierSourceId(SUPPLIER_ID)
          const dup = (
            await pg.raw(
              `select external_id, count(*) n from product where deleted_at is null and external_id like ? group by external_id having count(*) > 1`,
              [`${source}:%`]
            )
          ).rows
          check(s, "no duplicate supplier products", dup.length === 0, dup)
          const n = Number(
            (
              await pg.raw(
                `select count(*) n from product where deleted_at is null and external_id like ?`,
                [`${source}:%`]
              )
            ).rows[0].n
          )
          check(s, "every supplier product imported once", n === 6, n)
          const vdup = (
            await pg.raw(
              `select sku, count(*) n from product_variant where deleted_at is null and sku like 'ACME-%' group by sku having count(*) > 1`
            )
          ).rows
          check(s, "no duplicate supplier variants", vdup.length === 0, vdup)
        }
      )
    })

    it("C4 refund: crash after Stripe made the refund, before we recorded it", async () => {
      await scenario(
        "C4-refund",
        "kill -9 after the Stripe FIXTURE stored the refund, before the answer reached the backend",
        "restart; refund-reconcile-sweep job looks the attempt up; execute and retry again",
        async (s) => {
          // Self-contained: the test runner empties the tables between tests.
          const cartId = await readyCart()
          const st = await startCheckout(cartId)
          check(s, "start answers 200", st.status === 200, st.status)
          const csId = (await currentSession(cartId)).payment_collection
            .payment_sessions[0].data.checkout_session_id
          await payAndWait(cartId, csId, s)
          const order = (await orderIdForCart(cartId)) as string
          const storeId = (
            await pg.raw(`select sales_channel_id from "order" where id = ?`, [
              order,
            ])
          ).rows[0]?.sales_channel_id as string
          const created = await admin(
            "POST",
            "/admin/ac/post-purchase/refunds",
            {
              store_id: storeId,
              order_id: order,
              amount_minor: 100,
              currency: "eur",
              reason_code: "damaged",
              idempotency_key: `chaos-refund-${Date.now()}`,
            }
          )
          check(
            s,
            "refund request created",
            created.status === 200 || created.status === 201,
            created.data?.code ?? created.status
          )
          const refundId = created.data?.refund?.id
          const before = stripe.refunds.size
          stripe.afterNextRefundCreate = () => kill9()
          const crashed = await admin(
            "POST",
            `/admin/ac/post-purchase/refunds/${refundId}/execute`,
            {
              store_id: storeId,
            }
          ).then(
            (r) => `answered ${r.status} ${r.data?.code ?? ""}`,
            () => "connection lost"
          )
          s.notes.push(`execute: ${crashed}`)
          stripe.afterNextRefundCreate = null
          check(
            s,
            "Stripe FIXTURE holds exactly one new refund",
            stripe.refunds.size === before + 1,
            stripe.refunds.size - before
          )
          // Production setting (activation checklist step 4): the sweep is on.
          await kill9()
          await startChild({
            CHAOS_ALLOW_GOVERNANCE: "1",
            POST_PURCHASE_SCHEDULE: "on",
          })
          const path_ = `/admin/ac/post-purchase/refunds/${refundId}`
          const mid = await admin("GET", `${path_}?store_id=${storeId}`)
          s.notes.push(`state after restart: ${mid.data?.refund?.status}`)
          check(
            s,
            "refund is left submitted (not failed, not re-sendable)",
            mid.data?.refund?.status === "submitted",
            mid.data?.refund?.status
          )
          // The crashed execute still holds the order money lock (60 s lease):
          // retry until the answer is about the refund itself.
          const t = Date.now()
          const seen: string[] = []
          let again = await admin("POST", `${path_}/execute`, {
            store_id: storeId,
          })
          seen.push(`${again.status}:${again.data?.code}`)
          while (
            again.data?.code === "order_busy" &&
            Date.now() - t < 120_000
          ) {
            await new Promise((r) => setTimeout(r, 3000))
            again = await admin("POST", `${path_}/execute`, {
              store_id: storeId,
            })
            seen.push(`${again.status}:${again.data?.code}`)
          }
          s.notes.push(
            `execute after restart: ${[...new Set(seen)].join(",")} over ${Math.round((Date.now() - t) / 1000)} s`
          )
          check(
            s,
            "a second execute is refused by state once the lock lapses",
            again.status === 409 && again.data?.code !== "order_busy",
            `${again.status} ${again.data?.code}`
          )
          const retry = await admin("POST", `${path_}/retry`, {
            store_id: storeId,
          })
          check(
            s,
            "a retry is refused",
            retry.status >= 400,
            `${retry.status} ${retry.data?.code}`
          )
          check(
            s,
            "no second refund at Stripe after execute and retry",
            stripe.refunds.size === before + 1,
            stripe.refunds.size - before
          )
          s.notes.push(`sweep: ${await runJob("refund-reconcile-sweep")}`)
          let final = await admin("GET", `${path_}?store_id=${storeId}`)
          check(
            s,
            "the unattended sweep resolves the refund",
            final.data?.refund?.status === "succeeded",
            final.data?.refund?.status
          )
          if (final.data?.refund?.status === "submitted") {
            const rec = await admin("POST", `${path_}/reconcile`, {
              store_id: storeId,
            })
            s.notes.push(
              `manual reconcile: ${rec.status} ${rec.data?.code ?? ""}`
            )
            final = await admin("GET", `${path_}?store_id=${storeId}`)
          }
          check(
            s,
            "refund resolved as succeeded",
            final.data?.refund?.status === "succeeded",
            final.data?.refund?.status
          )
          check(
            s,
            "still exactly one refund at Stripe",
            stripe.refunds.size === before + 1,
            stripe.refunds.size - before
          )
          const ledger = (
            await pg.raw(
              `select kind, count(*) n from financial_entry where refund_request_id = ? and deleted_at is null group by kind`,
              [refundId]
            )
          ).rows
          s.notes.push(`ledger: ${JSON.stringify(ledger)}`)
          check(
            s,
            "refund booked in the ledger exactly once",
            ledger.length >= 1 && ledger.every((x: any) => Number(x.n) === 1),
            ledger
          )
        }
      )
    })

    it("C5 retention: crash in the middle of the redaction sweep", async () => {
      await scenario(
        "C5-retention",
        "kill -9 while data-retention redacts support messages (blocked on support_message)",
        "restart; job runs again",
        async (s) => {
          const cols = async (t: string) =>
            (
              await pg.raw(
                `select column_name, is_nullable, column_default, data_type from information_schema.columns where table_name = ?`,
                [t]
              )
            ).rows as any[]
          // Seed 1200 old inbound messages on resolved cases (3 batches of 500).
          const caseCols = await cols("support_case")
          const msgCols = await cols("support_message")
          const fill = (c: any, row: Record<string, unknown>, i: number) => {
            if (
              c.column_name in row ||
              c.is_nullable === "YES" ||
              c.column_default
            )
              return
            row[c.column_name] = c.data_type.includes("timestamp")
              ? new Date("2020-01-01")
              : c.data_type === "integer" || c.data_type === "numeric"
                ? 0
                : c.data_type === "jsonb" || c.data_type === "json"
                  ? JSON.stringify({})
                  : c.data_type === "boolean"
                    ? false
                    : `chaos-${c.column_name}-${i}`
          }
          const old = new Date("2020-01-01")
          const cases: Record<string, unknown>[] = []
          for (let i = 0; i < 12; i++) {
            const row: Record<string, unknown> = {
              id: `supc_chaos_${i}`,
              store_id: seed.sales_channel_id,
              status: "resolved",
              language: SUPPORT_LANGUAGES[0],
              channel: SUPPORT_CHANNELS[0],
              created_at: old,
              updated_at: old,
            }
            caseCols.forEach((c) => fill(c, row, i))
            cases.push(row)
          }
          await pg("support_case").insert(cases)
          const msgs: Record<string, unknown>[] = []
          for (let i = 0; i < 1200; i++) {
            const row: Record<string, unknown> = {
              id: `supm_chaos_${i}`,
              case_id: `supc_chaos_${i % 12}`,
              store_id: seed.sales_channel_id,
              direction: "inbound",
              body: `customer text ${i}`,
              language: SUPPORT_LANGUAGES[0],
              created_by: "customer",
              created_at: old,
              updated_at: old,
            }
            msgCols.forEach((c) => fill(c, row, i))
            msgs.push(row)
          }
          for (let i = 0; i < msgs.length; i += 300)
            await pg("support_message").insert(msgs.slice(i, i + 300))
          const counts = async () =>
            (
              await pg.raw(`select
                (select count(*) from "order") orders,
                (select count(*) from payment) payments,
                (select count(*) from financial_entry) ledger,
                (select count(*) from support_message where id like 'supm_chaos_%' and body like 'customer text %') unredacted,
                (select count(*) from retention_run) runs`)
            ).rows[0]
          const t0 = await counts()
          await kill9()
          await startChild({
            CHAOS_ALLOW_GOVERNANCE: "1",
            DATA_RETENTION: "on",
          })
          const lock = await lockTable("support_message")
          const pending = runJob("data-retention", 120_000).catch(() => "lost")
          try {
            await lock.waiter()
          } catch {
            s.notes.push("child never reached the redaction write")
          }
          await kill9()
          await lock.release()
          await pending
          const t1 = await counts()
          s.notes.push(`after crash: ${JSON.stringify(t1)}`)
          check(
            s,
            "crash left no half-redacted batch beyond whole batches",
            Number(t1.unredacted) % 500 === 1200 % 500 ||
              Number(t1.unredacted) === 1200,
            t1.unredacted
          )
          await startChild({
            CHAOS_ALLOW_GOVERNANCE: "1",
            DATA_RETENTION: "on",
          })
          s.notes.push(`rerun: ${await runJob("data-retention", 120_000)}`)
          const t2 = await counts()
          s.notes.push(`after rerun: ${JSON.stringify(t2)}`)
          check(
            s,
            "rerun redacts everything due",
            Number(t2.unredacted) === 0,
            t2.unredacted
          )
          check(
            s,
            "orders, payments and ledger untouched",
            t2.orders === t0.orders &&
              t2.payments === t0.payments &&
              t2.ledger === t0.ledger,
            { t0, t2 }
          )
          check(
            s,
            "rerun wrote one audit row",
            Number(t2.runs) === Number(t1.runs) + 1,
            { t1: t1.runs, t2: t2.runs }
          )
          const last = (
            await pg.raw(
              `select support_messages_redacted, failed_steps from retention_run order by created_at desc limit 1`
            )
          ).rows[0]
          s.notes.push(`audit row: ${JSON.stringify(last)}`)
          check(
            s,
            "audit row counts what the rerun redacted",
            Number(last?.support_messages_redacted) === Number(t1.unredacted),
            { audit: last, before_rerun: t1.unredacted }
          )
        }
      )
    })
  },
})
