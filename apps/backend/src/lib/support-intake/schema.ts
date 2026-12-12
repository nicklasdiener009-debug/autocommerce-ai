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

/**
 * Cleans customer message text before it is stored (B119-09). The text
 * stays plain text (never HTML-stripped: the admin and the classifier read
 * it as text and every renderer escapes it), but characters that only cause
 * harm are removed:
 * - NUL and other C0/C1 controls except tab and newline (Postgres `text`
 *   refuses NUL, and controls can garble logs and terminals);
 * - bidi embedding/override/isolate controls (U+202A-202E, U+2066-2069), so
 *   an admin sees the text in the order it was typed ("Trojan source");
 * - lone UTF-16 surrogates (no valid UTF-8 form), replaced by U+FFFD;
 * - BOM / zero-width no-break space (U+FEFF).
 * Line breaks become `\n`, and the text is NFC-normalised so one visible
 * text has one stored form.
 */
export function cleanMessage(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
    .replace(/[\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(
      /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
      "\ufffd"
    )
    .normalize("NFC")
    .trim()
}

/** At least one letter, digit, punctuation mark or symbol. */
export const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u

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
    message: z
      .string()
      // Raw size first, so a huge body is refused before any cleaning work.
      .max(MAX_MESSAGE_CHARS * 2)
      .transform(cleanMessage)
      .pipe(
        z
          .string()
          .min(1)
          .max(MAX_MESSAGE_CHARS)
          .refine((v) => VISIBLE.test(v), "message has no visible text")
      ),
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
