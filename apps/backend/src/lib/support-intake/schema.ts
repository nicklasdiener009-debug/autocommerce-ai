import { z } from "@medusajs/framework/zod"
import { isEmailTwin } from "../email/canonical"

/**
 * Body of POST /store/ac/support/contact (AG-010-02). Customer text is
 * untrusted data: size-limited here, stored as an inbound support message,
 * never executed or logged. `website` is a honeypot that people never see;
 * any value marks the request as automated.
 */

export const MAX_MESSAGE_CHARS = 5_000
export const MAX_EMAIL_CHARS = 254
/** JSON body limit for the route (middlewares.ts). */
export const CONTACT_BODY_LIMIT = "16kb"

export const HONEYPOT_FIELD = "website"

const EMAIL =
  /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,251}\.[a-z]{2,63}$/i

export const contactBody = z
  .strictObject({
    topic: z.enum(["question", "privacy_request"]).default("question"),
    privacy_kind: z.enum(["access", "deletion", "correction"]).optional(),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(MAX_EMAIL_CHARS)
      // Plain ASCII only, like the checkout address (SEC-0915-65): a
      // zero-width or look-alike twin would get its own per-address limit.
      .regex(/^[\x21-\x7e]+$/, "email is invalid")
      .regex(EMAIL, "email is invalid")
      .refine((v) => !isEmailTwin(v), "email is invalid"),
    language: z.enum(["nl", "de", "en"]),
    market: z
      .string()
      .regex(/^[a-z]{2}$/)
      .optional(),
    message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
    /** Optional guest order reference and token (order_access formats); never stored. */
    order_ref: z.string().min(1).max(64).optional(),
    token: z.string().min(1).max(256).optional(),
    [HONEYPOT_FIELD]: z.string().max(200).optional(),
  })
  .superRefine((b, ctx) => {
    if (b.topic === "privacy_request" && !b.privacy_kind)
      ctx.addIssue({
        code: "custom",
        path: ["privacy_kind"],
        message: "privacy_kind is required for a privacy request",
      })
    if (b.topic !== "privacy_request" && b.privacy_kind)
      ctx.addIssue({
        code: "custom",
        path: ["privacy_kind"],
        message: "privacy_kind belongs to a privacy request",
      })
    if (!!b.order_ref !== !!b.token)
      ctx.addIssue({
        code: "custom",
        path: ["token"],
        message: "order_ref and token go together",
      })
  })

export type ContactBody = z.infer<typeof contactBody>

/** True when the honeypot was filled (checked before validation). */
export function honeypotFilled(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false
  const v = (raw as Record<string, unknown>)[HONEYPOT_FIELD]
  return v !== undefined && v !== null && v !== ""
}
