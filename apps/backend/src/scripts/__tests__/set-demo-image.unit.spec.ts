import { demoImageInput } from "../set-demo-image"

describe("set-demo-image script", () => {
  it("sets the bundled image and an alt text", () => {
    expect(demoImageInput("prod_1", "Tischlampe Demo")).toEqual({
      selector: { id: "prod_1" },
      update: {
        thumbnail: "/demo/mug.svg",
        images: [
          { url: "/demo/mug.svg", metadata: { alt: "Tischlampe Demo" } },
        ],
      },
    })
  })

  it("refuses anything but a bundled demo image path", () => {
    expect(() =>
      demoImageInput("prod_1", "x", "https://img.example.test/a.svg")
    ).toThrow()
    expect(() => demoImageInput("prod_1", "x", "/demo/../etc.svg")).toThrow()
  })
})
