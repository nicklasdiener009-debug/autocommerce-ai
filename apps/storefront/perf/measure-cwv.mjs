// Core Web Vitals measurement (B172-04): LCP, CLS, TBT (long tasks over 50 ms
// between FCP and load end), transfer size per page. Real Chrome via Playwright
// against a running storefront (:8000) and perf/cwv-mock-backend.mjs.
// Usage: node perf/measure-cwv.mjs [runs] > numbers.json
import { chromium } from "@playwright/test"

const base = process.env.E2E_STOREFRONT_URL ?? "http://localhost:8000"
const runs = Number(process.argv[2] ?? 5)
const pages = {
  home: "/nl",
  product: "/nl/products/demo-mug",
  cart: "/nl/cart",
}
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  args: ["--no-sandbox"],
})
const out = {}
for (const [name, path] of Object.entries(pages)) {
  const samples = []
  for (let i = 0; i < runs; i++) {
    const ctx = await browser.newContext({
      viewport: process.env.DESKTOP
        ? { width: 1350, height: 940 }
        : { width: 412, height: 915 },
      deviceScaleFactor: 1,
    })
    await ctx.addCookies([{ name: "ac_cart", value: "cart_cwv", url: base }])
    const page = await ctx.newPage()
    let bytes = 0
    page.on("response", async (r) => {
      const len = Number(r.headers()["content-length"] ?? 0)
      bytes += len || (await r.body().catch(() => Buffer.alloc(0))).length
    })
    await page.addInitScript(() => {
      window.__m = { lcp: 0, cls: 0, tasks: [], fcp: 0, shifts: [] }
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) window.__m.lcp = e.startTime
      }).observe({ type: "largest-contentful-paint", buffered: true })
      new PerformanceObserver((l) => {
        for (const e of l.getEntries())
          if (!e.hadRecentInput) {
            window.__m.cls += e.value
            window.__m.shifts.push({
              v: e.value,
              t: Math.round(e.startTime),
              src: (e.sources || []).map(
                (x) =>
                  `${x.node?.nodeName}.${String(x.node?.className ?? "").slice(0, 30)} ${x.previousRect.y}->${x.currentRect.y}`
              ),
            })
          }
      }).observe({ type: "layout-shift", buffered: true })
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) {
          if (e.name === "first-contentful-paint") window.__m.fcp = e.startTime
        }
      }).observe({ type: "paint", buffered: true })
      new PerformanceObserver((l) => {
        for (const e of l.getEntries())
          window.__m.tasks.push([e.startTime, e.duration])
      }).observe({ type: "longtask", buffered: true })
    })
    await page.goto(base + path, { waitUntil: "load" })
    await page.waitForTimeout(1500)
    const m = await page.evaluate(() => window.__m)
    const tbt = m.tasks
      .filter(([s]) => s >= m.fcp)
      .reduce((a, [, d]) => a + Math.max(0, d - 50), 0)
    if (process.env.SHIFTS && m.shifts.length)
      console.error(name, JSON.stringify(m.shifts))
    samples.push({ lcp: m.lcp, cls: m.cls, tbt, kb: bytes / 1024 })
    await ctx.close()
  }
  out[name] = Object.fromEntries(
    ["lcp", "cls", "tbt", "kb"].map((k) => [
      k,
      Number(median(samples.map((s) => s[k])).toFixed(k === "cls" ? 4 : 1)),
    ])
  )
}
await browser.close()
console.log(
  JSON.stringify(
    {
      runs,
      viewport: process.env.DESKTOP
        ? "1350x940 (no throttling)"
        : "412x915 (no throttling)",
      pages: out,
    },
    null,
    2
  )
)
