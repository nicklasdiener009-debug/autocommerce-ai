import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import path from "node:path"

/**
 * Starts and stops fixtures/store-api-server.ts as its own Node process
 * (PROMPT-007 AG-007-09), following rate-limit-processes.spec.ts.
 */

const SERVER = path.join(__dirname, "store-api-server.ts")

export type ServerProcess = {
  child: ChildProcessWithoutNullStreams
  baseUrl: string
  stop: () => Promise<void>
}

export async function startServerProcess(
  databaseUrl: string,
  port: number,
  timeoutMs = 120_000
): Promise<ServerProcess> {
  const child = spawn(
    process.execPath,
    ["-r", "ts-node/register/transpile-only", SERVER, String(port)],
    {
      cwd: path.join(__dirname, "../.."),
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        // The production API server role: no subscribers or jobs (ADR-0002).
        MEDUSA_WORKER_MODE: "server",
        // No admin build in tests; the store API is all this server needs.
        DISABLE_MEDUSA_ADMIN: "true",
        TS_NODE_TRANSPILE_ONLY: "true",
        // These specs check what the server computes, not the catalogue read
        // cache (AG-015-46), which would hide another process's write for up
        // to its TTL.
        STORE_READ_CACHE_TTL_MS: "0",
        NODE_OPTIONS: "",
      },
      stdio: ["pipe", "pipe", "pipe"],
    }
  )
  let out = ""
  let err = ""
  child.stdout.on("data", (d) => (out += d))
  child.stderr.on("data", (d) => (err += d))
  const exited = new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code))
  )
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`server process not ready in ${timeoutMs} ms: ${err}`))
    }, timeoutMs)
    const check = () => {
      if (out.includes(`ready ${port}\n`)) {
        clearTimeout(timer)
        resolve()
      }
    }
    child.stdout.on("data", check)
    void exited.then((code) => {
      clearTimeout(timer)
      reject(new Error(`server process exited ${code}: ${err.slice(-4000)}`))
    })
  })
  return {
    child,
    baseUrl: `http://127.0.0.1:${port}`,
    stop: async () => {
      if (child.exitCode === null) {
        child.kill("SIGTERM")
        const timer = setTimeout(() => child.kill("SIGKILL"), 20_000)
        await exited
        clearTimeout(timer)
      }
    },
  }
}

/** A store API call with a publishable key; never throws on a status. */
export async function storeCall(
  baseUrl: string,
  key: string,
  method: "GET" | "POST",
  route: string,
  body?: unknown
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      "x-publishable-api-key": key,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, data: text ? JSON.parse(text) : null }
}
