import { existsSync } from "node:fs"
import { join } from "node:path"
import { asValue } from "@medusajs/framework/awilix"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { applyTestEnv } from "../helpers"
import {
  EXCEPTION_PORT_KEY,
  RecordingExceptionPort,
} from "../../src/lib/ops/exception-port"
import { GOVERNANCE_PORT_KEY } from "../../src/lib/ops/governance-port"
import { ORDER_OPS_MODULE } from "../../src/modules/order-ops"
import type OrderOpsModuleService from "../../src/modules/order-ops/service"
import {
  orderOpsDeps,
  type OrderOpsDeps,
} from "../../src/workflows/order-ops/deps"
import {
  NOTICE_MAX_ATTEMPTS,
  sendNotice,
} from "../../src/workflows/order-ops/notices"

/**
 * Fulfilment notices against the REAL governance module (AG-011-01), no
 * fake governance port. The mail side is a recording fake (simulation: no
 * order, no recipient, nothing sent). The outage is simulated by making the
 * real module's authorize reject (a spy on the resolved instance), because a
 * real outage cannot be produced inside the test database.
 *
 * Fails when the governance module is missing from the tree.
 */

// The governance module is on main since wave 1: a missing module is a
// failure, never a silent skip (review R2-L3).
if (!existsSync(join(__dirname, "../../src/modules/governance/index.ts")))
  throw new Error(
    "order-ops-governance.spec: src/modules/governance is missing from this tree"
  )

applyTestEnv()
jest.setTimeout(240 * 1000)

const STORE = "sc_store_ops_gov"

describe("fulfilment notices with the real governance module", () => {
  medusaIntegrationTestRunner({
    testSuite: ({ getContainer }) => {
      let container: MedusaContainer
      const exceptions = new RecordingExceptionPort()
      const sends: unknown[] = []
      const governance = () => container.resolve(GOVERNANCE_PORT_KEY) as any
      const ops = () =>
        container.resolve<OrderOpsModuleService>(ORDER_OPS_MODULE)

      const deps = (): OrderOpsDeps => ({
        ...orderOpsDeps(container),
        mail: {
          effectMode: () => "simulation",
          prepare: async () => ({
            kind: "ready",
            to: "buyer@example.test",
            template: "fulfilment-shipped",
            market: "nl",
            data: { locale: "nl-NL", display_id: 1, parcels: [] } as never,
          }),
          send: async (i) => {
            sends.push(i)
          },
          lookup: async () => null,
        },
      })

      const notice = async (order_id: string) => {
        await ops().ensure({
          order_id,
          store_id: STORE,
          actor: { type: "system", id: "test" },
        })
        const [id] = await ops().ensureNotices([
          { order_id, store_id: STORE, kind: "shipped", subject_ref: order_id },
        ])
        return id
      }
      const dueNow = (id: string) =>
        container
          .resolve(ContainerRegistrationKeys.PG_CONNECTION)
          .raw(
            `update order_ops_notice set next_attempt_at = now() where id = ?`,
            [id]
          )

      beforeAll(() => {
        container = getContainer()
      })

      beforeEach(() => {
        container.register(EXCEPTION_PORT_KEY, asValue(exceptions))
        exceptions.opened.length = 0
        sends.length = 0
        jest.restoreAllMocks()
      })

      it("resolves the real governance module, not a fake", () => {
        expect(typeof governance().authorize).toBe("function")
        expect(typeof governance().setBudgetLimit).toBe("function")
      })

      it("customer_message.send at its default level 0 is denied; nothing is sent; one store exception", async () => {
        const id = await notice("order_og_1")
        expect(await sendNotice(deps(), id)).toBe("denied")
        expect(sends).toHaveLength(0)
        expect((await ops().getNotice(id, STORE)).status).toBe("denied")
        // Parked notices are visible: one open exception per store.
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "governance_denied",
            reason_code: "customer_notices_denied",
            subject_type: "store",
            subject_id: STORE,
          }),
        ])
        const second = await notice("order_og_1b")
        expect(await sendNotice(deps(), second)).toBe("denied")
        expect(exceptions.opened).toHaveLength(1)
      })

      it("an outage is retried with backoff, never sent, and opens an exception once it keeps failing", async () => {
        const id = await notice("order_og_2")
        const spy = jest
          .spyOn(governance(), "authorize")
          .mockRejectedValue(new Error("connection terminated"))
        for (let i = 1; i < NOTICE_MAX_ATTEMPTS; i++) {
          expect(await sendNotice(deps(), id)).toBe("retry")
          const n = await ops().getNotice(id, STORE)
          expect([n.status, n.last_reason]).toEqual([
            "pending",
            "governance_unavailable",
          ])
          expect(exceptions.opened).toHaveLength(0)
          await dueNow(id)
        }
        expect(await sendNotice(deps(), id)).toBe("failed")
        expect(spy).toHaveBeenCalledTimes(NOTICE_MAX_ATTEMPTS)
        expect(sends).toHaveLength(0)
        expect(exceptions.opened).toEqual([
          expect.objectContaining({
            kind: "governance_denied",
            reason_code: "governance_unavailable",
            subject_type: "store",
            subject_id: STORE,
            dedupe_key: `governance_unavailable:${STORE}`,
            store_id: STORE,
          }),
        ])
        // Governance is back: an admin requeues, and the real module decides.
        spy.mockRestore()
        await ops().requeueNotice({
          notice_id: id,
          store_id: STORE,
          actor: { type: "admin", id: "user_og" },
        })
        expect(await sendNotice(deps(), id)).toBe("denied")
        expect(sends).toHaveLength(0)
      })
    },
  })
})
