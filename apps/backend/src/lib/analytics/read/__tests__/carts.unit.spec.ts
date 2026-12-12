import {
  CART_COUNTS_DISABLED,
  cartCounts,
  type CartCountPorts,
  type RawCart,
} from "../carts"

const FROM = new Date("2026-10-01T00:00:00.000Z")
const TO = new Date("2026-11-01T00:00:00.000Z")
const IN = "2026-10-10T12:00:00.000Z"

type Store = Awaited<ReturnType<CartCountPorts["getStore"]>>

const STORES: Record<string, Store> = {
  sp_1: {
    id: "sp_1",
    sales_channel_id: "sc_1",
    measurement_cart_counts_enabled: true,
  },
  sp_2: {
    id: "sp_2",
    sales_channel_id: "sc_2",
    measurement_cart_counts_enabled: true,
  },
  sp_off: {
    id: "sp_off",
    sales_channel_id: "sc_3",
    measurement_cart_counts_enabled: false,
  },
}

const cart = (
  id: string,
  products: string[],
  over: Partial<RawCart> = {}
): RawCart => ({
  id,
  sales_channel_id: "sc_1",
  created_at: IN,
  items: products.map((product_id) => ({ product_id })),
  ...over,
})

/**
 * In-memory ports. `withDeleted` holds every line ever added (soft-deleted
 * ones included); `current` the live lines. The fake filters by channel and
 * period like the real query, unless `leaky` returns everything.
 */
function fakePorts(opts: {
  withDeleted?: RawCart[]
  current?: RawCart[]
  access?: string[]
  stores?: Record<string, Store>
  leaky?: boolean
}) {
  const calls: { port: string; arg: unknown }[] = []
  const stores = opts.stores ?? STORES
  const ports: CartCountPorts = {
    async getStore(id) {
      calls.push({ port: "getStore", arg: id })
      const s = stores[id]
      if (!s) throw new Error("store_not_found")
      return s
    },
    async carts(filter) {
      calls.push({ port: "carts", arg: filter })
      const all = opts.withDeleted ?? []
      if (opts.leaky) return all
      return all.filter(
        (c) =>
          c.sales_channel_id === filter.sales_channel_id &&
          new Date(c.created_at as string) >= filter.created_from &&
          new Date(c.created_at as string) < filter.created_to &&
          (c.items ?? []).some((i) =>
            (filter.product_ids ?? [i.product_id]).includes(
              i.product_id as string
            )
          )
      )
    },
    async currentCarts(ids) {
      calls.push({ port: "currentCarts", arg: ids })
      const all = opts.current ?? opts.withDeleted ?? []
      return opts.leaky ? all : all.filter((c) => ids.includes(c.id))
    },
    async orderAccess(ids) {
      calls.push({ port: "orderAccess", arg: ids })
      const access = opts.access ?? []
      return (
        opts.leaky ? access : access.filter((id) => ids.includes(id))
      ).map((cart_id) => ({ cart_id }))
    },
  }
  return { ports, calls }
}

const run = (
  ports: CartCountPorts,
  over: Partial<Parameters<typeof cartCounts>[0]> = {}
) =>
  cartCounts(
    {
      store: "sp_1",
      product_ids: ["prod_1", "prod_2"],
      from: FROM,
      to: TO,
      ...over,
    },
    ports
  )

describe("cartCounts switch", () => {
  it("off: returns cart_counts_disabled and reads no cart or order_access row", async () => {
    const { ports, calls } = fakePorts({
      withDeleted: [cart("cart_1", ["prod_1"])],
      access: ["cart_1"],
    })
    const result = await run(ports, { store: "sp_off" })
    expect(result).toEqual({ disabled: CART_COUNTS_DISABLED })
    expect(calls.map((c) => c.port)).toEqual(["getStore"])
  })

  it.each([undefined, null, "true", 1])(
    "a switch value of %p counts as off",
    async (value) => {
      const stores = {
        sp_1: { ...STORES.sp_1, measurement_cart_counts_enabled: value as any },
      }
      const { ports, calls } = fakePorts({
        stores,
        withDeleted: [cart("cart_1", ["prod_1"])],
      })
      expect(await run(ports)).toEqual({ disabled: "cart_counts_disabled" })
      expect(calls.map((c) => c.port)).toEqual(["getStore"])
    }
  )

  it("an unknown store throws and reads nothing else", async () => {
    const { ports, calls } = fakePorts({})
    await expect(run(ports, { store: "sp_missing" })).rejects.toThrow(
      "store_not_found"
    )
    expect(calls.map((c) => c.port)).toEqual(["getStore"])
  })

  it("on: never exposes a ratio, cart ID or order ID", async () => {
    const { ports } = fakePorts({
      withDeleted: [cart("cart_1", ["prod_1"])],
      access: ["cart_1"],
    })
    const result = await run(ports)
    const text = JSON.stringify(result)
    expect(text).not.toContain("cart_1")
    expect(text).not.toMatch(/per_view|ratio|rate/)
    expect(result).toEqual({
      products: {
        prod_1: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 1,
          checkout_starts_label: "estimated",
        },
        prod_2: {
          carts_with_product: 0,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
      },
    })
  })
})

describe("cartCounts carts_with_product", () => {
  it("spike test 3: adding, raising and removing a product in one cart counts as one cart", async () => {
    // Raise = same line, higher quantity; remove = soft-deleted line still read
    // with deleted rows; adding again after removal = a second line.
    const withDeleted = [cart("cart_1", ["prod_1", "prod_1"])]
    const current = [cart("cart_1", [])]
    const { ports } = fakePorts({ withDeleted, current, access: [] })
    const result = await run(ports)
    expect(result).toEqual({
      products: {
        prod_1: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
        prod_2: {
          carts_with_product: 0,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
      },
    })
  })

  it("counts each cart once per product and several products per cart", async () => {
    const { ports, calls } = fakePorts({
      withDeleted: [
        cart("cart_1", ["prod_1", "prod_2", "prod_1"]),
        cart("cart_2", ["prod_1", "prod_other"]),
        cart("cart_3", ["prod_other"]),
      ],
    })
    const result = await run(ports)
    expect(result).toEqual({
      products: {
        prod_1: {
          carts_with_product: 2,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
        prod_2: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
      },
    })
    expect(calls.find((c) => c.port === "carts")?.arg).toEqual({
      sales_channel_id: "sc_1",
      product_ids: ["prod_1", "prod_2"],
      created_from: FROM,
      created_to: TO,
    })
    expect(calls.find((c) => c.port === "orderAccess")?.arg).toEqual([
      "cart_1",
      "cart_2",
    ])
  })

  it("deduplicates requested product IDs and returns zeros for products without carts", async () => {
    const { ports, calls } = fakePorts({ withDeleted: [] })
    const result = await run(ports, { product_ids: ["prod_9", "prod_9"] })
    expect(result).toEqual({
      products: {
        prod_9: {
          carts_with_product: 0,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
      },
    })
    expect(calls.map((c) => c.port)).toEqual(["getStore", "carts"])
  })

  it("no product IDs: reads no cart", async () => {
    const { ports, calls } = fakePorts({
      withDeleted: [cart("cart_1", ["prod_1"])],
    })
    expect(await run(ports, { product_ids: [] })).toEqual({ products: {} })
    expect(calls.map((c) => c.port)).toEqual(["getStore"])
  })

  it("ignores lines without a product and carts without items", async () => {
    const { ports } = fakePorts({
      leaky: true,
      withDeleted: [
        cart("cart_1", [], { items: [{ product_id: null }, {}] }),
        cart("cart_2", [], { items: null }),
        cart("cart_3", [], { items: undefined }),
      ],
    })
    const result = await run(ports, { product_ids: ["prod_1"] })
    expect(result).toEqual({
      products: {
        prod_1: {
          carts_with_product: 0,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
      },
    })
  })
})

describe("cartCounts stores and period", () => {
  const mixed = [
    cart("cart_a", ["prod_1"], { sales_channel_id: "sc_1" }),
    cart("cart_b", ["prod_1"], { sales_channel_id: "sc_2" }),
    cart("cart_c", ["prod_1"], { sales_channel_id: "sc_2" }),
  ]

  it("two stores never mix", async () => {
    const one = fakePorts({
      withDeleted: mixed,
      access: ["cart_a", "cart_b", "cart_c"],
    })
    const two = fakePorts({
      withDeleted: mixed,
      access: ["cart_a", "cart_b", "cart_c"],
    })
    expect(await run(one.ports, { product_ids: ["prod_1"] })).toEqual({
      products: {
        prod_1: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 1,
          checkout_starts_label: "estimated",
        },
      },
    })
    expect(
      await run(two.ports, { store: "sp_2", product_ids: ["prod_1"] })
    ).toEqual({
      products: {
        prod_1: {
          carts_with_product: 2,
          carts_label: "actual",
          checkout_starts: 2,
          checkout_starts_label: "estimated",
        },
      },
    })
  })

  it("drops rows of another store, outside the period or repeated, even if a port returns them", async () => {
    const rows = [
      ...mixed,
      cart("cart_a", ["prod_1"]),
      cart("cart_early", ["prod_1"], {
        created_at: "2026-09-30T23:59:59.999Z",
      }),
      cart("cart_end", ["prod_1"], { created_at: TO }),
      cart("cart_null", ["prod_1"], { created_at: null }),
      cart("cart_nochannel", ["prod_1"], { sales_channel_id: null }),
      cart("cart_first", ["prod_1"], { created_at: FROM }),
    ]
    const { ports, calls } = fakePorts({
      leaky: true,
      withDeleted: rows,
      access: ["cart_a", "cart_b", "cart_early", "cart_unknown"],
    })
    const result = await run(ports, { product_ids: ["prod_1"] })
    expect(result).toEqual({
      products: {
        prod_1: {
          carts_with_product: 2,
          carts_label: "actual",
          checkout_starts: 1,
          checkout_starts_label: "estimated",
        },
      },
    })
    expect(calls.find((c) => c.port === "orderAccess")?.arg).toEqual([
      "cart_a",
      "cart_first",
    ])
    expect(calls.find((c) => c.port === "currentCarts")?.arg).toEqual([
      "cart_a",
    ])
  })
})

describe("cartCounts checkout_starts", () => {
  it("counts order_access rows by the cart's current products", async () => {
    const withDeleted = [
      cart("cart_1", ["prod_1", "prod_2"]),
      cart("cart_2", ["prod_1"]),
      cart("cart_3", ["prod_2"]),
    ]
    // cart_1 removed prod_2 before checkout; cart_3 never started one.
    const current = [
      cart("cart_1", ["prod_1"]),
      cart("cart_2", ["prod_1"]),
      cart("cart_3", ["prod_2"]),
    ]
    const { ports, calls } = fakePorts({
      withDeleted,
      current,
      access: ["cart_1", "cart_2"],
    })
    expect(await run(ports)).toEqual({
      products: {
        prod_1: {
          carts_with_product: 2,
          carts_label: "actual",
          checkout_starts: 2,
          checkout_starts_label: "estimated",
        },
        prod_2: {
          carts_with_product: 2,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
      },
    })
    expect(calls.find((c) => c.port === "currentCarts")?.arg).toEqual([
      "cart_1",
      "cart_2",
    ])
  })

  it("no started checkout: reads no current cart", async () => {
    const { ports, calls } = fakePorts({
      withDeleted: [cart("cart_1", ["prod_1"])],
      access: [],
    })
    await run(ports)
    expect(calls.map((c) => c.port)).toEqual([
      "getStore",
      "carts",
      "orderAccess",
    ])
  })

  it("a repeated order_access or current cart row counts once", async () => {
    const { ports } = fakePorts({
      leaky: true,
      withDeleted: [cart("cart_1", ["prod_1"])],
      current: [
        cart("cart_1", ["prod_1"]),
        cart("cart_1", ["prod_1"]),
        cart("cart_x", ["prod_1"]),
      ],
      access: ["cart_1", "cart_1"],
    })
    expect(await run(ports, { product_ids: ["prod_1"] })).toEqual({
      products: {
        prod_1: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 1,
          checkout_starts_label: "estimated",
        },
      },
    })
  })

  it("a current cart that moved to another store is not counted", async () => {
    const { ports } = fakePorts({
      withDeleted: [cart("cart_1", ["prod_1"])],
      current: [cart("cart_1", ["prod_1"], { sales_channel_id: "sc_2" })],
      access: ["cart_1"],
    })
    expect(await run(ports, { product_ids: ["prod_1"] })).toEqual({
      products: {
        prod_1: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
      },
    })
  })
})

describe("cartCounts rows split by cart", () => {
  const row = (products: string[], over: Partial<RawCart> = {}) =>
    cart("cart_1", products, over)

  it("merges one cart split over several rows instead of dropping later rows", async () => {
    const { ports, calls } = fakePorts({
      leaky: true,
      withDeleted: [row(["prod_1"]), row(["prod_2"]), row(["prod_1"])],
      current: [row([]), row(["prod_2"]), row(["prod_1"])],
      access: ["cart_1"],
    })
    expect(await run(ports)).toEqual({
      products: {
        prod_1: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 1,
          checkout_starts_label: "estimated",
        },
        prod_2: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 1,
          checkout_starts_label: "estimated",
        },
      },
    })
    expect(calls.find((c) => c.port === "orderAccess")?.arg).toEqual(["cart_1"])
  })

  it("a row of the same cart from another store or period adds nothing", async () => {
    const { ports } = fakePorts({
      leaky: true,
      withDeleted: [
        row(["prod_1"]),
        row(["prod_2"], { sales_channel_id: "sc_2" }),
        row(["prod_2"], { created_at: TO }),
      ],
      current: [row(["prod_1"]), row(["prod_2"], { sales_channel_id: "sc_2" })],
      access: ["cart_1"],
    })
    expect(await run(ports)).toEqual({
      products: {
        prod_1: {
          carts_with_product: 1,
          carts_label: "actual",
          checkout_starts: 1,
          checkout_starts_label: "estimated",
        },
        prod_2: {
          carts_with_product: 0,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
      },
    })
  })
})

describe("cartCounts store without a sales channel", () => {
  it("counts nothing, even rows without a channel", async () => {
    const stores = { sp_1: { ...STORES.sp_1, sales_channel_id: null as any } }
    const { ports } = fakePorts({
      leaky: true,
      stores,
      withDeleted: [cart("cart_1", ["prod_1"], { sales_channel_id: null })],
      access: ["cart_1"],
    })
    expect(await run(ports, { product_ids: ["prod_1"] })).toEqual({
      products: {
        prod_1: {
          carts_with_product: 0,
          carts_label: "actual",
          checkout_starts: 0,
          checkout_starts_label: "estimated",
        },
      },
    })
  })
})
