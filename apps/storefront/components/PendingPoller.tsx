"use client"
import { useRouter } from "next/navigation"
import { useEffect, useState, useTransition } from "react"
import { POLL_INTERVAL_MS, shouldScheduleRefresh } from "@/lib/payment-state"
import { StatusMessage } from "./StatusMessage"

/**
 * While the backend says `pending`: refresh the server-rendered page every
 * 2 s for at most 60 s, then stop and offer a manual check (contract section 7).
 */
export function PendingPoller({
  text,
}: {
  text: {
    pending: string
    stalled: string
    checkAgain: string
    checking: string
  }
}) {
  const router = useRouter()
  const [attempts, setAttempts] = useState(0)
  const [refreshing, startTransition] = useTransition()
  const elapsed = attempts * POLL_INTERVAL_MS

  useEffect(() => {
    if (!shouldScheduleRefresh("pending", elapsed)) return
    const timer = window.setTimeout(() => {
      startTransition(() => router.refresh())
      setAttempts((count) => count + 1)
    }, POLL_INTERVAL_MS)
    return () => window.clearTimeout(timer)
  }, [elapsed, router])

  const stalled = !shouldScheduleRefresh("pending", elapsed)
  const phase = stalled ? "stalled" : "polling"

  return (
    <div data-poll-phase={phase} data-testid="pending-poller">
      <StatusMessage tone={stalled ? "warning" : "info"}>
        <p>{stalled ? text.stalled : text.pending}</p>
      </StatusMessage>
      {stalled ? (
        <button
          type="button"
          className="button"
          disabled={refreshing}
          onClick={() => startTransition(() => router.refresh())}
        >
          {refreshing ? text.checking : text.checkAgain}
        </button>
      ) : null}
    </div>
  )
}
