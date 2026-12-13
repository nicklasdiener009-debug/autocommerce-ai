import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

// B143-04: docs/ops/jobs.md lists every scheduled job with its cron and time
// zone; this test keeps the table equal to the registry (src/jobs/*.ts
// configs) and checks that the backend image does not move the time zone.

const JOBS_DIR = join(__dirname, "..")
const REPO = join(__dirname, "../../../../..")
const doc = readFileSync(join(REPO, "docs/ops/jobs.md"), "utf8")

type Row = { file: string; name: string; cron: string; tz: string }
const rows: Row[] = doc
  .split("\n")
  .filter((l) => /^\| `[^`]+\.ts` \|/.test(l))
  .map((l) => {
    const c = l.split("|").map((x) => x.trim().replace(/^`|`$/g, ""))
    return { file: c[1], name: c[2], cron: c[3], tz: c[4] }
  })

const jobFiles = readdirSync(JOBS_DIR)
  .filter((f) => f.endsWith(".ts"))
  .sort()

describe("docs/ops/jobs.md matches the job registry", () => {
  it("lists every job file exactly once", () => {
    expect(rows.map((r) => r.file).sort()).toEqual(jobFiles)
  })

  it.each(jobFiles)(
    "%s: name and cron equal the exported config",
    async (file) => {
      const mod = await import(join(JOBS_DIR, file))
      expect(typeof mod.default).toBe("function")
      const row = rows.find((r) => r.file === file)!
      expect({ name: mod.config.name, cron: mod.config.schedule }).toEqual({
        name: row.name,
        cron: row.cron,
      })
      // five-field cron, no seconds field and no per-job time zone
      expect(String(mod.config.schedule).split(/\s+/)).toHaveLength(5)
      expect(mod.config.tz ?? mod.config.timezone).toBeUndefined()
    }
  )

  it("every job runs in UTC and the backend image does not set another TZ", () => {
    expect(rows.length).toBeGreaterThan(0)
    expect(new Set(rows.map((r) => r.tz))).toEqual(new Set(["UTC"]))
    const dockerfile = readFileSync(
      join(REPO, "apps/backend/Dockerfile"),
      "utf8"
    )
    const tz = dockerfile.match(/\bTZ=("?)([^\s"\\]+)\1/)
    expect(tz === null || tz[2] === "UTC").toBe(true)
  })

  it("job names are unique", () => {
    const names = rows.map((r) => r.name)
    expect(new Set(names).size).toBe(names.length)
  })
})
