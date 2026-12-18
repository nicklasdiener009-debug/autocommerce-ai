/**
 * Readable lines for the content gate's 409 answers (AG-007-22): the admin
 * shows one translated line per reason code. Pure; the page passes `t`.
 */

export type GateReason = { code: string; field?: string }

const KNOWN = /^[a-z][a-z0-9_]{0,63}$/

/** Reasons of a `content_gate_failed` body; anything malformed is dropped. */
export function gateReasons(body: unknown): GateReason[] {
  const list = (body as { reasons?: unknown } | null)?.reasons
  if (!Array.isArray(list)) return []
  return list.flatMap((r) =>
    r && typeof r.code === "string" && KNOWN.test(r.code)
      ? [
          {
            code: r.code,
            ...(typeof r.field === "string" ? { field: r.field } : {}),
          },
        ]
      : []
  )
}

export type Translate = (key: string, vars?: Record<string, string>) => string

/**
 * One line per reason ("The weight is missing (variant:variant_1)"). An
 * unknown code still shows its code, so a new reason is never hidden.
 */
export function gateLines(
  body: { code?: string; reasons?: unknown },
  t: Translate
): string[] {
  if (body.code === "content_gate_unavailable")
    return [t("acControl.contentGate.content_gate_unavailable")]
  return gateReasons(body).map((r) => {
    const key = `acControl.contentGate.${r.code}`
    const text = t(key, { field: r.field ?? "" })
    return text === key || text === "" ? r.code : text
  })
}
