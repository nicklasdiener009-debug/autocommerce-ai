/**
 * The whole backend as one crashable process for the B136-08 chaos drill.
 * Boots the real app from medusa-config.ts in "shared" mode (HTTP routes plus
 * the event, workflow and job workers), against the test database named in
 * DATABASE_URL. argv: <port>. Prints "ready <port>" once it listens. The drill
 * kills it with SIGKILL; there is no graceful path on purpose.
 *
 * stdin commands (one per line), answered on stdout:
 *   job <name>  runs src/jobs/<name>.ts once in this process ->
 *               "job-done <name>" or "job-failed <name> <error name>"
 *
 * FIXTURE governance: with CHAOS_ALLOW_GOVERNANCE=1 the governance port is an
 * allow-all fake (like post-purchase.spec.ts), so a refund reaches the Stripe
 * FIXTURE without an approval round. The drill tests crash recovery, not
 * governance policy.
 */
import path from "node:path"
import readline from "node:readline"
import { asValue } from "@medusajs/framework/awilix"
import {
  GOVERNANCE_PORT_KEY,
  type GovernancePort,
} from "../../src/lib/ops/governance-port"

// eslint-disable-next-line @typescript-eslint/no-require-imports
const express = require(
  require.resolve("express", {
    paths: [require.resolve("@medusajs/framework")],
  })
)

const allowAll: GovernancePort = {
  async authorize() {
    return { decision: "allow", policy_version: "chaos-fixture" }
  },
  async confirm() {
    // FIXTURE: nothing reserved, nothing to confirm.
  },
  async isPaused() {
    return false
  },
}

async function main() {
  const port = Number(process.argv[2])
  const app = express()
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const loaders = require("@medusajs/medusa/loaders/index").default
  const { container } = await loaders({
    directory: path.resolve(__dirname, "../.."),
    expressApp: app,
  })
  if (process.env.CHAOS_ALLOW_GOVERNANCE === "1") {
    container.register(GOVERNANCE_PORT_KEY, asValue(allowAll))
  }
  await new Promise<void>((resolve, reject) => {
    const s = app.listen(port, "127.0.0.1")
    s.once("listening", () => resolve())
    s.once("error", reject)
  })
  const rl = readline.createInterface({ input: process.stdin })
  rl.on("line", (line) => {
    const [cmd, name] = line.trim().split(/\s+/)
    if (cmd !== "job" || !/^[a-z0-9-]+$/.test(name ?? "")) return
    void (async () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const job = require(
          path.join(__dirname, "../../src/jobs", name)
        ).default
        await job(container)
        process.stdout.write(`job-done ${name}\n`)
      } catch (e) {
        process.stdout.write(
          `job-failed ${name} ${e instanceof Error ? e.name : "unknown"}\n`
        )
      }
    })()
  })
  process.stdout.write(`ready ${port}\n`)
}

main().catch((e) => {
  process.stderr.write(String(e?.stack ?? e) + "\n")
  process.exit(1)
})
