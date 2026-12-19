/**
 * Event bus queue name per environment (B175-08).
 *
 * Medusa's Redis event bus defaults to the queue "events-queue". Two
 * environments (staging, production) that share one Redis would then share one
 * queue, and a worker of one would process the other's webhooks against the
 * wrong database. The queue name therefore always carries the environment.
 * An explicit EVENT_QUEUE_NAME wins, except the shared default.
 */
export const DEFAULT_EVENT_QUEUE = "events-queue"

export function eventQueueName(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env.EVENT_QUEUE_NAME ?? "").trim()
  if (explicit && explicit !== DEFAULT_EVENT_QUEUE) {
    return explicit.replace(/[^A-Za-z0-9_-]/g, "-")
  }
  // BullMQ rejects ":" in queue names, so only [A-Za-z0-9_-] is used.
  const label =
    (env.AC_ENVIRONMENT ?? "").trim() ||
    (env.NODE_ENV === "production" ? "production" : "development")
  return `${DEFAULT_EVENT_QUEUE}-${label.replace(/[^A-Za-z0-9_-]/g, "-")}`
}
