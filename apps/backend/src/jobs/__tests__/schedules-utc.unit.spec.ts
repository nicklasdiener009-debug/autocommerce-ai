import { readFileSync, readdirSync } from "fs"
import { join } from "path"

/**
 * B120-03: Medusa reads a job's cron `schedule` in the process time zone.
 * The schedules (owner digest Monday 06:00, measurement 03:30, reports 00:15)
 * are chosen for UTC, so the runtime image pins TZ=UTC. On a host in
 * Europe/Amsterdam the 00:15 reports job would fire at 22:15/23:15Z the day
 * before and report one day late.
 */
describe("job schedules run in UTC", () => {
  const root = join(__dirname, "..", "..", "..")

  it("the runtime image sets TZ=UTC", () => {
    const docker = readFileSync(join(root, "Dockerfile"), "utf8")
    const runtime = docker.slice(docker.indexOf("AS runtime"))
    expect(runtime).toMatch(/\bTZ=UTC\b/)
  })

  it("every scheduled job has a unique name and a 5-field cron", async () => {
    const dir = join(__dirname, "..")
    const names = new Set<string>()
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8")
      const name = /name:\s*"([^"]+)"/.exec(src)?.[1]
      const schedule = /schedule:\s*"([^"]+)"/.exec(src)?.[1]
      expect([f, !!name, !!schedule]).toEqual([f, true, true])
      expect(names.has(name!)).toBe(false)
      names.add(name!)
      expect(schedule!.trim().split(/\s+/)).toHaveLength(5)
    }
    expect(names.size).toBeGreaterThanOrEqual(15)
  })
})
