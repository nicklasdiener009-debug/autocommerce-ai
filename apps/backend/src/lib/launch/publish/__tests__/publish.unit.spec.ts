import {
  LockContentionError,
  LockUnavailableError,
  type LockPort,
} from "../../../supplier/orchestrator/lock"
import type { ValidationInputs } from "../../../validation/types"
import { price } from "../../__fixtures__/inputs"
import { approvalBinding, costFresh, stockFresh } from "../package"
import { publicationLockKey, withProductLock } from "../publish"
import { asProductStatus, matchesIntended, ownPrices } from "../state"

/** Pure parts of launch and publication (product-lifecycle.md section 7.2). */

const NOW = "2026-12-11T12:00:00.000Z"
const ago = (minutes: number) =>
  new Date(Date.parse(NOW) - minutes * 60_000).toISOString()

function inputs(
  rows: Partial<ValidationInputs["supplier_variants"][number]>[],
  variants = ["variant_1"]
): ValidationInputs {
  return {
    now: NOW,
    variants: variants.map((id) => ({ id })),
    supplier: { stock_max_age_minutes: 60, cost_max_age_minutes: 60 },
    supplier_variants: rows.map((r) => ({
      variant_id: "variant_1",
      stock_stale: false,
      stock_observed_at: ago(5),
      cost_status: "valid",
      cost_observed_at: ago(5),
      ...r,
    })),
  } as unknown as ValidationInputs
}

describe("stock and cost freshness", () => {
  it("is fresh only when every variant has one fresh supplier row", () => {
    expect(stockFresh(inputs([{}]))).toBe(true)
    expect(costFresh(inputs([{}]))).toBe(true)
    expect(stockFresh(inputs([{ stock_stale: true }]))).toBe(false)
    expect(stockFresh(inputs([{ stock_observed_at: ago(61) }]))).toBe(false)
    expect(stockFresh(inputs([{ stock_observed_at: null }]))).toBeNull()
    expect(stockFresh(inputs([{ stock_stale: null }]))).toBeNull()
    expect(costFresh(inputs([{ cost_status: "stale" }]))).toBe(false)
    expect(costFresh(inputs([{ cost_status: "invalid" }]))).toBeNull()
    expect(costFresh(inputs([{ cost_status: null }]))).toBeNull()
    expect(costFresh(inputs([{ cost_observed_at: ago(90) }]))).toBe(false)
  })

  it("is unknown without variants, or with a variant mapped twice or not at all", () => {
    expect(stockFresh(inputs([{}], []))).toBeNull()
    expect(stockFresh(inputs([{}, {}]))).toBeNull()
    expect(stockFresh(inputs([{}], ["variant_1", "variant_2"]))).toBeNull()
    // One stale variant decides, whatever the order.
    expect(
      stockFresh(
        inputs(
          [{ variant_id: "variant_2" }, { stock_stale: true }],
          ["variant_2", "variant_1", "variant_3"]
        )
      )
    ).toBe(false)
  })
})

describe("store state reads", () => {
  it("keeps the store market's priced rows with a known VAT basis", () => {
    const rows = [
      {
        variant_id: "v1",
        market: "nl",
        price: { currency: "EUR", amount_minor: "3995" },
        includes_vat: true,
      },
      {
        variant_id: "v1",
        market: "de",
        price: { currency: "EUR", amount_minor: "4495" },
        includes_vat: true,
      },
      {
        variant_id: "v2",
        market: "nl",
        price: { currency: "EUR", amount_minor: "100" },
        includes_vat: null,
      },
    ] as ValidationInputs["prices"]
    expect(ownPrices({ prices: rows }, { market: "nl" })).toEqual([
      price("v1", "3995"),
    ])
  })

  it("reads any Medusa status but published as draft", () => {
    expect(asProductStatus("published")).toBe("published")
    for (const s of ["draft", "proposed", "rejected", null, undefined])
      expect(asProductStatus(s)).toBe("draft")
  })

  it("matches the intended link, every intended price and the status", () => {
    const intended = { linked: true, prices: [price("v1", "3995")] }
    const after = {
      product_status: "published" as const,
      store: { linked: true, prices: [price("v1", "3995"), price("v2", "10")] },
    }
    expect(matchesIntended(after, intended, "published")).toBe(true)
    expect(matchesIntended(after, intended, "draft")).toBe(false)
    expect(
      matchesIntended(
        { ...after, store: { ...after.store, linked: false } },
        intended,
        "published"
      )
    ).toBe(false)
    expect(
      matchesIntended(
        { ...after, store: { linked: true, prices: [price("v1", "4000")] } },
        intended,
        "published"
      )
    ).toBe(false)
    expect(
      matchesIntended(
        { ...after, store: { linked: true, prices: [] } },
        intended,
        "published"
      )
    ).toBe(false)
  })
})

describe("approval binding", () => {
  it("binds a launch approval to the package and a publication approval to the product", () => {
    const pkg = { id: "lpkg_1", product_id: "prod_1", store_id: "acstore_a" }
    expect(approvalBinding(pkg, "launch")).toEqual({
      subject_type: "launch",
      subject_id: "lpkg_1",
      store_id: "acstore_a",
    })
    expect(approvalBinding(pkg, "publication")).toEqual({
      subject_type: "publication",
      subject_id: "prod_1",
      store_id: "acstore_a",
    })
  })
})

describe("product lock", () => {
  const lock = (acquire: LockPort["acquire"]) => {
    const release = jest.fn(async () => undefined)
    return { port: { acquire, release } as LockPort, release }
  }

  it("runs the job under a lock per product and always releases it", async () => {
    const { port, release } = lock(async () => undefined)
    await expect(withProductLock(port, "prod_1", async () => 42)).resolves.toBe(
      42
    )
    await expect(
      withProductLock(port, "prod_1", async () => {
        throw new Error("step failed")
      })
    ).rejects.toThrow("step failed")
    expect(release).toHaveBeenCalledTimes(2)
    expect((release.mock.calls[0] as unknown[])[0]).toBe(
      publicationLockKey("prod_1")
    )
  })

  it("renews the lease with the same owner, and reports a lost lock", async () => {
    let calls = 0
    const { port } = lock(async () => {
      if (++calls > 2) throw new LockContentionError()
    })
    await withProductLock(port, "prod_1", async (lease) => {
      await lease.renew()
      await expect(lease.renew()).rejects.toMatchObject({ code: "lock_lost" })
    })
  })

  it("answers 423 when the product is busy and 503 when locking is down", async () => {
    const job = jest.fn()
    await expect(
      withProductLock(
        lock(async () => {
          throw new LockContentionError()
        }).port,
        "prod_1",
        job
      )
    ).rejects.toMatchObject({ code: "publication_busy", status: 423 })
    await expect(
      withProductLock(
        lock(async () => {
          throw new LockUnavailableError()
        }).port,
        "prod_1",
        job
      )
    ).rejects.toMatchObject({ code: "lock_unavailable", status: 503 })
    expect(job).not.toHaveBeenCalled()
  })
})
