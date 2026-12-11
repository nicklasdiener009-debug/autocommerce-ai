import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { parseExpireArgs } from "../../../../scripts/validation-expire"
import { LIFECYCLE_MODULE } from "../../../../modules/lifecycle"
import { PRODUCT_VALIDATION_MODULE } from "../../../../modules/product-validation"
import { SUPPLIER_CATALOGUE_MODULE } from "../../../../modules/supplier-catalogue"
import {
  checkAfterCostAlert,
  checkAfterSync,
  containerExpiryLinks,
  containerSweepDeps,
} from "../medusa"
import { sweepExpiry, type SweepDeps } from "../sweep"

const ACTOR = { actor_type: "system" as const, actor_id: "validation-expiry" }

/**
 * Links in state 5 without a finished run: each check is a repair (5 -> 3).
 * `broken` links fail on every read.
 */
function world(states: Record<string, number>) {
  const state = new Map(Object.entries(states))
  const checked: string[] = []
  const broken = new Set<string>()
  const locks = new Map<string, string>()
  const logs: string[] = []
  const lifecycle = {
    // Two state 5 events per link, as after a second validation.
    listLifecycleEventRecords: jest.fn(async (f: any, c: any) =>
      [...state.keys()]
        .sort()
        .flatMap((link_id) => [
          { id: `${link_id}_1`, link_id },
          { id: `${link_id}_2`, link_id },
        ])
        .filter((e) => !f.link_id || e.link_id > f.link_id.$gt)
        .slice(0, c.take)
    ),
    currentStates: async (ids: string[]) =>
      new Map(ids.filter((i) => state.has(i)).map((i) => [i, state.get(i)!])),
    currentState: async (id: string) => state.get(id) ?? null,
    recordTransition: async (t: any) => {
      if (state.get(t.link_id) !== t.from) throw new Error("gate_not_met")
      state.set(t.link_id, t.to)
    },
  }
  const modules: Record<string, unknown> = {
    [LIFECYCLE_MODULE]: lifecycle,
    [PRODUCT_VALIDATION_MODULE]: {
      latestFinishedRunsByStore: async (id: string) => {
        checked.push(id)
        if (broken.has(id))
          throw Object.assign(new Error("Titel: Tasse 39,95"), {
            code: "read_failed",
          })
        return []
      },
      expireRun: async () => true,
    },
    [SUPPLIER_CATALOGUE_MODULE]: {
      listSupplierProductLinks: async (f: any) =>
        f.supplier_id === "acme" ? [...state.keys()].map((id) => ({ id })) : [],
      findVariantOwners: async (_s: string, [v]: string[]) =>
        new Map(v === "ext_b" ? [[v, "product_b"]] : []),
      findProductLinks: async () => new Map([["product_b", { id: "b" }]]),
    },
    [Modules.LOCKING]: {
      acquire: async (key: string, { ownerId }: any) => {
        if (locks.has(key) && locks.get(key) !== ownerId)
          throw new Error("Failed to acquire lock")
        locks.set(key, ownerId)
      },
      release: async (key: string) => void locks.delete(key),
    },
    [ContainerRegistrationKeys.LOGGER]: {
      info: (m: string) => void logs.push(m),
      warn: (m: string) => void logs.push(m),
    },
  }
  const container = {
    resolve: (k: string) => {
      if (!(k in modules)) throw new Error(`not registered: ${k}`)
      return modules[k]
    },
  } as unknown as MedusaContainer
  return { state, checked, broken, locks, logs, lifecycle, modules, container }
}

const settled = () => new Promise((r) => setTimeout(r, 20))

describe("sweepExpiry", () => {
  let w: ReturnType<typeof world>
  let deps: SweepDeps
  beforeEach(() => {
    w = world({ a: 5, b: 5, c: 3, d: 5, e: 6, f: 5 })
    deps = containerSweepDeps(w.container)
  })
  const sweep = (o: { after?: string | null; limit?: number } = {}) =>
    sweepExpiry(deps, { actor: ACTOR, ...o })

  it("checks every link in state 5 once, in a stable order", async () => {
    const r = await sweep()
    expect(w.checked.filter((id, i) => w.checked.indexOf(id) === i)).toEqual([
      "a",
      "b",
      "d",
      "f",
    ])
    expect(r).toEqual({
      next: null,
      counts: {
        checked: 4,
        unchanged: 0,
        expired: 0,
        repaired: 4,
        needs_launch_handling: 0,
        busy: 0,
        errors: 0,
      },
    })
    expect(Object.fromEntries(w.state)).toEqual({
      a: 3,
      b: 3,
      c: 3,
      d: 3,
      e: 6,
      f: 3,
    })
  })

  it("is bounded and continues where it stopped", async () => {
    const first = await sweep({ limit: 2 })
    expect([first.next, first.counts.checked]).toEqual(["b", 2])
    const second = await sweep({ after: first.next, limit: 2 })
    expect([second.next, second.counts.checked]).toEqual([null, 2])
    expect(new Set(w.checked)).toEqual(new Set(["a", "b", "d", "f"]))
  })

  it("pages past links that have left state 5", async () => {
    w = world({
      ...Object.fromEntries(
        Array.from({ length: 600 }, (_, i) => [`x${1000 + i}`, 3])
      ),
      z: 5,
    })
    deps = containerSweepDeps(w.container)
    expect((await sweep({ limit: 1 })).counts.repaired).toBe(1)
    expect(w.lifecycle.listLifecycleEventRecords).toHaveBeenCalledTimes(3)
  })

  it("goes on after a failing link, counts it and tries it again later", async () => {
    w.broken.add("b")
    const r = await sweep()
    expect(r.counts).toMatchObject({ checked: 4, repaired: 3, errors: 1 })
    expect(w.state.get("b")).toBe(5)
    w.broken.clear()
    expect((await sweep()).counts).toMatchObject({ checked: 1, repaired: 1 })
  })

  it("logs IDs, codes and counts only", async () => {
    w.broken.add("b")
    await sweep()
    expect(w.logs).toContain(
      "[validation] validation_expiry.check_failed link_id=b code=read_failed"
    )
    expect(w.logs).toContain(
      "[validation] validation_expiry.repaired link_id=a"
    )
    expect(w.logs.join()).not.toMatch(/Tasse|39/)
  })

  it("counts a link that a run holds as busy", async () => {
    w.locks.set("product-validation:a", "a run")
    expect((await sweep()).counts).toMatchObject({ busy: 1, repaired: 3 })
    expect(w.state.get("a")).toBe(5)
  })

  it("is harmless twice at once", async () => {
    const [x, y] = await Promise.all([sweep(), sweep()])
    expect(x.counts.repaired + y.counts.repaired).toBe(4)
    expect(x.counts.errors + y.counts.errors).toBe(0)
    expect([...w.state.values()]).toEqual([3, 3, 3, 3, 6, 3])
  })

  it("dry run changes nothing", async () => {
    const r = await sweepExpiry(deps, { actor: ACTOR, dry_run: true })
    expect(r.counts.repaired).toBe(4)
    expect(w.state.get("a")).toBe(5)
    expect(w.logs[0]).toContain("dry_run=true")
  })

  describe("hooks", () => {
    it("after a sync, check the supplier's links in state 5", async () => {
      expect(checkAfterSync(w.container, "other")).toBeUndefined()
      await settled()
      expect(w.checked).toEqual([])
      checkAfterSync(w.container, "acme")
      await settled()
      expect(new Set(w.checked)).toEqual(new Set(["a", "b", "d", "f"]))
      expect(w.state.get("a")).toBe(3)
    })

    it("after an accepted cost alert, check the link of the variant", async () => {
      const alert = { supplier_id: "acme", external_variant_id: "ext_b" }
      checkAfterCostAlert(w.container, alert)
      checkAfterCostAlert(w.container, { ...alert, external_variant_id: "?" })
      await settled()
      expect(new Set(w.checked)).toEqual(new Set(["b"]))
      expect(w.state.get("b")).toBe(3)
    })

    it("never throw and log a failure with its code only", async () => {
      delete w.modules[SUPPLIER_CATALOGUE_MODULE]
      expect(() => checkAfterSync(w.container, "acme")).not.toThrow()
      await settled()
      expect(w.logs).toEqual([
        "[validation] validation_expiry.hook_failed supplier_id=acme code=Error",
      ])
      // Not even a container without a logger.
      w.modules = {}
      const empty = {
        resolve: () => {
          throw new Error("empty")
        },
      } as unknown as MedusaContainer
      expect(() => checkAfterSync(empty, "acme")).not.toThrow()
      await settled()
    })

    it("do not hold up the caller", () => {
      checkAfterSync(w.container, "acme")
      expect(w.checked).toEqual([])
    })
  })

  it("has no link for a variant without an owner", async () => {
    const links = containerExpiryLinks(w.container)
    expect(await links.ofVariant("acme", "unknown")).toBeNull()
  })
})

describe("validation:expire arguments", () => {
  it("takes one link or all, and an optional dry-run", () => {
    expect(parseExpireArgs(["splink_1"])).toEqual({
      link_id: "splink_1",
      dry_run: false,
    })
    expect(parseExpireArgs(["all", "dry-run"])).toEqual({
      link_id: null,
      dry_run: true,
    })
    for (const a of [
      [],
      ["dry-run"],
      ["bad id"],
      ["all", "dryrun"],
      ["a", "dry-run", "b"],
    ])
      expect(() => parseExpireArgs(a)).toThrow(/usage/)
  })
})
