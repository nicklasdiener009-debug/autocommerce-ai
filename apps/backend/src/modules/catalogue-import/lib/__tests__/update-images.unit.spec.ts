import { resolveUpdateImages } from "../update-images"

describe("resolveUpdateImages (IR-203)", () => {
  const fail = async () => [] as string[]

  it("supplier re-import where every mirror fails empties the images, never keeps supplier URLs", async () => {
    const r = await resolveUpdateImages(
      { supplier: true, mirror: fail },
      ["https://supplier.example/a.jpg"]
    )
    expect(r).toEqual({ set: true, images: [] })
  })

  it("supplier feed without images leaves existing images alone", async () => {
    const r = await resolveUpdateImages({ supplier: true, mirror: fail }, [])
    expect(r.set).toBe(false)
  })

  it("mirrored URLs are used", async () => {
    const r = await resolveUpdateImages(
      { supplier: true, mirror: async () => ["/mirror/x.jpg"] },
      ["https://supplier.example/a.jpg"]
    )
    expect(r).toEqual({ set: true, images: ["/mirror/x.jpg"] })
  })

  it("without a mirror the URLs pass through", async () => {
    const r = await resolveUpdateImages({}, ["u"])
    expect(r).toEqual({ set: true, images: ["u"] })
  })
})
