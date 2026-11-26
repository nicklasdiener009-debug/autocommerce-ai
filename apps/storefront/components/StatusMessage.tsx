import type { ReactNode } from "react"
import styles from "./StatusMessage.module.css"

export type StatusTone = "info" | "success" | "warning" | "error"

/** Inline notice. Errors are announced immediately, the rest politely. */
export function StatusMessage({
  tone = "info",
  title,
  children,
  testId,
}: {
  tone?: StatusTone
  title?: string
  children?: ReactNode
  testId?: string
}) {
  return (
    <div
      className={`${styles.message} ${styles[tone]}`}
      role={tone === "error" ? "alert" : "status"}
      data-testid={testId}
    >
      {title ? <p className={styles.title}>{title}</p> : null}
      {children}
    </div>
  )
}

export function LoadingState({ label }: { label: string }) {
  return (
    <div className={styles.loading} role="status" aria-live="polite">
      <span className={styles.spinner} aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}
