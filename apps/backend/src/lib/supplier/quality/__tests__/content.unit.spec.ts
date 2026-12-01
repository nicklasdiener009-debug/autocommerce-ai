import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { medusaContentPort } from "../content"

/** The read-only Medusa adapter behind the quality score's content rules. */

function container(products: any[], translations: any[]) {
  const calls: { graph?: any; translations?: any } = {}
  const c = {
    resolve(key: string) {
      if (key === ContainerRegistrationKeys.QUERY) {
        return {
          graph: async (q: any) => {
            calls.graph = q
            return { data: products }
          },
        }
      }
      if (key === Modules.TRANSLATION) {
        return {
          listTranslations: async (filter: any, cfg: any) => {
            calls.translations = { filter, cfg }
            return translations
          },
        }
      }
      throw new Error(`unexpected ${key}`)
    },
  }
  return { c: c as any, calls }
}

describe("medusaContentPort", () => {
  it("reads German base content, Dutch translations and image counts; reads only", async () => {
    const { c, calls } = container(
      [
        {
          id: "prod_1",
          title: "Becher",
          description: "Beschreibung",
          images: [{ id: "i1" }, { id: "i2" }],
        },
        { id: "prod_2", title: "Teller", description: null, images: null },
      ],
      [
        {
          reference_id: "prod_1",
          translations: { title: "Beker", description: "Omschrijving" },
        },
        { reference_id: "prod_2", translations: null },
        { reference_id: "prod_unknown", translations: { title: "x" } },
      ]
    )
    const out = await medusaContentPort(c).contentOf(["prod_1", "prod_2"])
    expect(out.get("prod_1")).toEqual({
      product_id: "prod_1",
      de: { title: "Becher", description: "Beschreibung" },
      nl: { title: "Beker", description: "Omschrijving" },
      images: 2,
    })
    expect(out.get("prod_2")).toEqual({
      product_id: "prod_2",
      de: { title: "Teller", description: null },
      nl: { title: null, description: null },
      images: 0,
    })
    expect(out.has("prod_unknown")).toBe(false)
    expect(calls.graph).toMatchObject({
      entity: "product",
      filters: { id: ["prod_1", "prod_2"] },
    })
    expect(calls.translations.filter).toEqual({
      reference_id: ["prod_1", "prod_2"],
      reference: "product",
      locale_code: "nl-NL",
    })
  })

  it("does no lookup for an empty id list", async () => {
    const { c, calls } = container([], [])
    expect((await medusaContentPort(c).contentOf([])).size).toBe(0)
    expect(calls.graph).toBeUndefined()
  })
})
