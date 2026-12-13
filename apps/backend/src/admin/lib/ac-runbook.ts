/**
 * Runbook links for the exceptions screen (B142-06). One anchor per exception
 * kind in docs/operations/exception-runbook.md (a unit test keeps both in
 * step). Unknown kinds fall back to the top of the document.
 */
export const RUNBOOK_URL =
  "https://github.com/nicklasdiener009-debug/autocommerce-ai/blob/main/docs/operations/exception-runbook.md"

export function runbookHref(kind: string): string {
  return /^[a-z_]+$/.test(kind) ? `${RUNBOOK_URL}#${kind}` : RUNBOOK_URL
}
