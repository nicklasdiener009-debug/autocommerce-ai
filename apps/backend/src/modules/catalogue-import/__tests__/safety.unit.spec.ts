import { parseFeed } from "../lib/parse"
import { validateFeed } from "../lib/validate"
import { productSafetySchema } from "../../../lib/product-safety"
import { readFileSync } from "node:fs"
import { join } from "node:path"

/** B162-04b: GPSR Art. 19 product safety information in the catalogue feed. */
const SAMPLES = join(__dirname, "../../../scripts/catalogue-samples")
const sample = () =>
  JSON.parse(readFileSync(join(SAMPLES, "demo-supplier.json"), "utf8"))
const opts = { imageHosts: ["img.example.test"] }
const validate = (feed: unknown) =>
  validateFeed(parseFeed(JSON.stringify(feed), "json"), opts)

const maker = (country: string) => ({
  name: "Maker",
  address: "1 Example Road, City",
  contact: "safety@maker.example.test",
  country,
})

describe("product safety schema", () => {
  it("accepts an EU manufacturer without a responsible person", () => {
    expect(
      productSafetySchema.safeParse({ manufacturer: maker("DE") }).success
    ).toBe(true)
  })
  it("requires an EU responsible person for a manufacturer outside the EU", () => {
    expect(
      productSafetySchema.safeParse({ manufacturer: maker("CN") }).success
    ).toBe(false)
    expect(
      productSafetySchema.safeParse({
        manufacturer: maker("CN"),
        responsible_person: maker("US"),
      }).success
    ).toBe(false)
    expect(
      productSafetySchema.safeParse({
        manufacturer: maker("CN"),
        responsible_person: maker("NL"),
      }).success
    ).toBe(true)
  })
  it("needs an e-mail or https contact and refuses markup", () => {
    expect(
      productSafetySchema.safeParse({
        manufacturer: { ...maker("DE"), contact: "phone 123" },
      }).success
    ).toBe(false)
    expect(
      productSafetySchema.safeParse({
        manufacturer: {
          ...maker("DE"),
          contact: "https://maker.example.test/contact",
        },
      }).success
    ).toBe(true)
    expect(
      productSafetySchema.safeParse({
        manufacturer: { ...maker("DE"), name: "<b>x</b>" },
      }).success
    ).toBe(false)
  })
})

describe("publishing gate (CATALOGUE_GPSR_REQUIRED)", () => {
  const saved = process.env.CATALOGUE_GPSR_REQUIRED
  afterEach(() => {
    if (saved === undefined) delete process.env.CATALOGUE_GPSR_REQUIRED
    else process.env.CATALOGUE_GPSR_REQUIRED = saved
  })
  it("refuses a published product without safety information when required", () => {
    process.env.CATALOGUE_GPSR_REQUIRED = "1"
    const r = validate(sample())
    const published = r.invalid.find((i) => i.external_id === "DS-1001")
    expect(published?.errors.map((e) => e.code)).toContain("missing_field")
    expect(published?.errors.map((e) => e.path)).toContain("safety")
    // a draft product may still be imported without it
    expect(r.valid.map((v) => v.product.external_id)).toEqual(["DS-1002"])
  })
  it("accepts it with safety information, and is off only with an explicit 0", () => {
    process.env.CATALOGUE_GPSR_REQUIRED = "1"
    const f = sample()
    f.products[0].safety = { manufacturer: maker("NL") }
    expect(validate(f).invalid).toEqual([])
    delete process.env.CATALOGUE_GPSR_REQUIRED
    expect(validate(sample()).invalid.length).toBeGreaterThan(0)
    process.env.CATALOGUE_GPSR_REQUIRED = "0"
    expect(validate(sample()).invalid).toEqual([])
  })
})
