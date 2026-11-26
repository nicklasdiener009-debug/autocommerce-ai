"use client"
import { useRouter } from "next/navigation"
import { useTransition } from "react"

/** Re-render the current page from the server (e.g. after a 429 or 5xx). */
export function RetryButton({
  label,
  busyLabel,
}: {
  label: string
  busyLabel: string
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  return (
    <button
      type="button"
      className="button"
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
      data-testid="status-retry"
    >
      {pending ? busyLabel : label}
    </button>
  )
}
