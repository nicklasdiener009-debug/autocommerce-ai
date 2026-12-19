// Mock Medusa store routes for the Core Web Vitals measurement (B172-04).
// Synthetic catalogue, no real data. Usage: node perf/cwv-mock-backend.mjs [port]
import { createServer } from "node:http"

const port = Number(process.argv[2] ?? 9100)
const names = [
  "mug",
  "notebook",
  "poster",
  "socks",
  "t-shirt",
  "tote-bag",
  "water-bottle",
  "cap",
]
const products = names.map((n, i) => ({
  id: `prod_${n}`,
  handle: `demo-${n}`,
  title: `Demo ${n}`,
  subtitle: null,
  description: `Synthetic ${n} for performance measurement.`,
  thumbnail: `/demo/${n}.svg`,
  images: [{ id: `img_${n}`, url: `http://localhost:8000/demo/${n}.svg` }],
  options: [
    { id: "o", title: "Standaard", values: [{ id: "v", value: "Standaard" }] },
  ],
  variants: [
    {
      id: `variant_${n}`,
      title: "Standaard",
      sku: `DEMO-${i}`,
      manage_inventory: true,
      allow_backorder: false,
      inventory_quantity: 50,
      options: [{ id: "ov", value: "Standaard", option_id: "o" }],
      calculated_price: {
        calculated_amount: 10 + i,
        calculated_amount_with_tax: 10 + i,
        currency_code: "eur",
      },
    },
  ],
}))
const regions = [
  {
    id: "reg_nl",
    name: "NL",
    currency_code: "eur",
    countries: [{ iso_2: "nl" }],
  },
  {
    id: "reg_de",
    name: "DE",
    currency_code: "eur",
    countries: [{ iso_2: "de" }],
  },
]
const cart = {
  id: "cart_cwv",
  region_id: "reg_nl",
  currency_code: "eur",
  items: products.slice(0, 2).map((p, i) => ({
    id: `item_${i}`,
    title: "Standaard",
    product_title: p.title,
    product_id: p.id,
    product_handle: p.handle,
    variant_id: p.variants[0].id,
    variant_title: "Standaard",
    thumbnail: `http://localhost:8000${p.thumbnail}`,
    quantity: 1 + i,
    unit_price: 10 + i,
    subtotal: (10 + i) * (1 + i),
    total: (10 + i) * (1 + i),
  })),
  shipping_methods: [],
  item_subtotal: 32,
  subtotal: 32,
  shipping_total: 0,
  tax_total: 5.5,
  total: 32,
}
const send = (res, body, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(body))
}
createServer((req, res) => {
  const url = new URL(req.url, "http://x")
  req.resume()
  if (url.pathname === "/store/regions") return send(res, { regions })
  if (url.pathname === "/store/products") {
    const h = url.searchParams.get("handle")
    return send(res, {
      products: h ? products.filter((p) => p.handle === h) : products,
      count: products.length,
    })
  }
  if (url.pathname.startsWith("/store/carts")) return send(res, { cart })
  if (url.pathname === "/health") return send(res, { ok: true })
  console.error("mock 404", req.method, url.pathname)
  send(res, { code: "not_found", message: "not found" }, 404)
}).listen(port, () => console.log(`cwv mock backend on ${port}`))
