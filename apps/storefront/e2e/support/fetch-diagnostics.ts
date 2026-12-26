// Failure diagnostics for the E2E fetch helpers. A failed fetch is logged to
// the job log (method, URL path, error cause, time since the last order
// fixture finished) and rethrown unchanged: no retry, no changed assertion.
let lastSeedFinishedAt: number | undefined

/** Called when an order fixture process has finished. */
export function markSeedFinished() {
  lastSeedFinishedAt = Date.now()
}

type Cause = { code?: string; message?: string }

/** `fetch` that logs which call failed before rethrowing the same error. Never logs tokens, headers or bodies. */
export async function diagFetch(
  url: string,
  init?: RequestInit
): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (error) {
    const method = init?.method ?? "GET"
    let path = url
    try {
      path = new URL(url).pathname
    } catch {
      // Keep the raw value.
    }
    const cause = (error as { cause?: Cause }).cause
    const since =
      lastSeedFinishedAt === undefined
        ? "no order fixture yet"
        : `${Date.now() - lastSeedFinishedAt} ms`
    console.error(
      `[e2e-fetch-failed] ${method} ${path} | error=${String(error)} | cause.code=${cause?.code ?? "-"} cause.message=${cause?.message ?? "-"} | since last seedOrder finished: ${since}`
    )
    throw error
  }
}
