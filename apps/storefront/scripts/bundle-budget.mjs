#!/usr/bin/env node
// B137-04: client JS budget per route, checked against a committed baseline.
// Run after `next build`:  node scripts/bundle-budget.mjs [--update]
// Fails (exit 1) when any route's first-load JS (gzip) or the total client JS
// grows more than BUDGET_TOLERANCE (default 10 %) over perf/bundle-baseline.json,
// or when a route in the baseline disappears from the build.
import {
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  statSync,
} from "node:fs"
import { gzipSync } from "node:zlib"
import { join, relative, sep } from "node:path"
import vm from "node:vm"

const root = new URL("..", import.meta.url).pathname
const dist = join(root, ".next")
const baselinePath = join(root, "perf", "bundle-baseline.json")
const tolerance = Number(process.env.BUDGET_TOLERANCE ?? "0.10")
const update = process.argv.includes("--update")

if (!existsSync(join(dist, "build-manifest.json"))) {
  console.error("bundle-budget: no .next build found, run `pnpm build` first")
  process.exit(2)
}

const gz = new Map()
const gzSize = (file) => {
  if (!gz.has(file))
    gz.set(file, gzipSync(readFileSync(join(dist, file))).length)
  return gz.get(file)
}
const norm = (f) => f.replace(/^\/_next\//, "")

const build = JSON.parse(
  readFileSync(join(dist, "build-manifest.json"), "utf8")
)
const polyfills = new Set(build.polyfillFiles ?? [])
const rootMain = (build.rootMainFiles ?? []).map(norm)

// Every app route's client reference manifest lists the client chunks of the
// page and its layouts/boundaries (entryJSFiles). It is a script that assigns
// globalThis.__RSC_MANIFEST[route]; run it in an empty context to read it.
function manifests(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...manifests(p))
    else if (name === "page_client-reference-manifest.js") out.push(p)
  }
  return out
}

const routes = {}
for (const file of manifests(join(dist, "server", "app"))) {
  const ctx = { globalThis: {} }
  ctx.globalThis = ctx
  vm.runInNewContext(readFileSync(file, "utf8"), ctx, { timeout: 1000 })
  for (const [route, m] of Object.entries(ctx.__RSC_MANIFEST ?? {})) {
    const files = new Set(rootMain)
    for (const list of Object.values(m.entryJSFiles ?? {}))
      for (const f of list) if (f.endsWith(".js")) files.add(norm(f))
    for (const f of polyfills) files.delete(f)
    routes[route] = [...files].reduce((n, f) => n + gzSize(f), 0)
  }
}

const chunkDir = join(dist, "static", "chunks")
const allChunks = []
const walk = (d) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n)
    if (statSync(p).isDirectory()) walk(p)
    else if (n.endsWith(".js"))
      allChunks.push(relative(dist, p).split(sep).join("/"))
  }
}
walk(chunkDir)
const total = allChunks
  .filter((f) => !polyfills.has(f))
  .reduce((n, f) => n + gzSize(f), 0)

const current = {
  unit: "bytes gzip, client JS without the nomodule polyfill",
  total,
  routes: Object.fromEntries(
    Object.entries(routes).sort(([a], [b]) => a.localeCompare(b))
  ),
}
const kb = (n) => (n / 1024).toFixed(1) + " KB"

if (update) {
  writeFileSync(baselinePath, JSON.stringify(current, null, 2) + "\n")
  console.log(
    `bundle-budget: baseline written (${Object.keys(routes).length} routes, total ${kb(total)})`
  )
  process.exit(0)
}
if (!existsSync(baselinePath)) {
  console.error(
    "bundle-budget: perf/bundle-baseline.json missing; run with --update and commit it"
  )
  process.exit(1)
}

const base = JSON.parse(readFileSync(baselinePath, "utf8"))
const failures = []
const check = (name, now, was) => {
  if (now === undefined)
    return failures.push(`${name}: missing from build (baseline ${kb(was)})`)
  const limit = Math.round(was * (1 + tolerance))
  const pct = (((now - was) / was) * 100).toFixed(1)
  const line = `${name.padEnd(44)} ${kb(now).padStart(9)}  baseline ${kb(was).padStart(9)}  ${pct}%`
  if (now > limit) failures.push(line)
  else console.log(line)
}
check("TOTAL", total, base.total)
for (const [route, was] of Object.entries(base.routes))
  check(route, routes[route], was)
for (const route of Object.keys(routes))
  if (!(route in base.routes))
    console.log(
      `${route}: new route ${kb(routes[route])} (not in baseline; run --update)`
    )

if (failures.length) {
  console.error(`bundle-budget: over +${tolerance * 100}% of baseline:`)
  for (const f of failures) console.error("  " + f)
  process.exit(1)
}
console.log(`bundle-budget: ok (tolerance +${tolerance * 100}%)`)
