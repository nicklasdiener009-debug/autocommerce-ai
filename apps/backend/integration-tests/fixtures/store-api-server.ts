/**
 * A separate Medusa API server process for the second-process test
 * (PROMPT-007 AG-007-09, spike case 4). It boots the real app from
 * medusa-config.ts in its own Node process, with its own module instances and
 * so its own in-memory pricing caches, against the test database named in
 * DATABASE_URL. argv: <port>. Prints "ready <port>" once it listens and shuts
 * down cleanly on SIGTERM, which is how the test restarts it.
 */
import path from "node:path"
import { GracefulShutdownServer } from "@medusajs/framework/utils"

/** Medusa's own express (not a direct dependency of the backend). */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const express = require(
  require.resolve("express", {
    paths: [require.resolve("@medusajs/framework")],
  })
)

async function main() {
  const port = Number(process.argv[2])
  const app = express()
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const loaders = require("@medusajs/medusa/loaders/index").default
  const { shutdown } = await loaders({
    directory: path.resolve(__dirname, "../.."),
    expressApp: app,
  })
  const server = GracefulShutdownServer.create(
    await new Promise<import("node:http").Server>((resolve, reject) => {
      const s = app.listen(port, "127.0.0.1")
      s.once("listening", () => resolve(s))
      s.once("error", reject)
    })
  )
  process.stdout.write(`ready ${port}\n`)
  process.once("SIGTERM", async () => {
    try {
      await server.shutdown()
      await shutdown()
    } finally {
      process.exit(0)
    }
  })
}

main().catch((e) => {
  process.stderr.write(String(e?.stack ?? e) + "\n")
  process.exit(1)
})
