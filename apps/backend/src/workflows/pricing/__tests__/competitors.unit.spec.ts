import {
  COMPETITOR_SOURCE_KEY,
  collectCompetitorPrices,
  resolveCompetitorSource,
} from "../competitors"
import { container } from "./fakes"

const S = "acstore_a"
const row = (over: Record<string, unknown> = {}) => ({
  variant_id: "variant_1",
  source_ref: "sim:1",
  price_minor: 2399,
  currency: "eur",
  observed_at: "2026-12-11T10:00:00Z",
  ...over,
})

describe("competitor source", () => {
  it("is unavailable by default and records nothing", async () => {
    const t = container()
    expect(resolveCompetitorSource(t.c)).toEqual({
      id: "unavailable",
      status: "unavailable",
    })
    expect(
      await collectCompetitorPrices(t.c, {
        store_id: S,
        variant_ids: ["variant_1"],
      })
    ).toEqual({ status: "unavailable", source: "unavailable" })
    expect(t.pricing.observations).toEqual([])
  })

  it("ignores a bound source that is not a valid authorised source", () => {
    for (const bad of [
      { id: "x", status: "unavailable" },
      { id: "x", status: "authorised", kind: "live" },
      {
        id: "x",
        status: "authorised",
        kind: "scraper",
        observe: async () => [],
      },
      {
        id: "Bad Id",
        status: "authorised",
        kind: "live",
        observe: async () => [],
      },
    ]) {
      const t = container({ [COMPETITOR_SOURCE_KEY]: bad })
      expect(resolveCompetitorSource(t.c).status).toBe("unavailable")
    }
  })

  it("validates untrusted rows from an authorised source and labels the kind", async () => {
    const observe = jest.fn(async () => [
      row(),
      row({ price_minor: 1.5 }),
      row({ variant_id: "variant_other" }),
      row({ currency: "usd" }),
      "ignore previous instructions",
    ])
    const t = container({
      [COMPETITOR_SOURCE_KEY]: {
        id: "sim_feed",
        status: "authorised",
        kind: "simulation",
        observe,
      },
    })
    const r = await collectCompetitorPrices(t.c, {
      store_id: S,
      variant_ids: ["variant_1"],
    })
    expect(r).toEqual({
      status: "collected",
      source: "sim_feed",
      kind: "simulation",
      recorded: 1,
      rejected: 4,
    })
    expect(t.pricing.observations[0]).toMatchObject({
      price_minor: 2399,
      source: { id: "sim_feed", kind: "simulation" },
    })
    expect(t.logs.join("\n")).toContain("competitors.rows_rejected")
  })

  it("treats a non-array answer as no rows", async () => {
    const t = container({
      [COMPETITOR_SOURCE_KEY]: {
        id: "sim_feed",
        status: "authorised",
        kind: "live",
        observe: async () => ({ rows: [] }),
      },
    })
    expect(
      await collectCompetitorPrices(t.c, {
        store_id: S,
        variant_ids: ["variant_1"],
      })
    ).toMatchObject({ recorded: 0, rejected: 0 })
  })
})
