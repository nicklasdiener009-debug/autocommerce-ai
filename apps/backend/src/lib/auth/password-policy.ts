/**
 * Password policy for admin credentials (B138-01). Medusa's emailpass
 * provider accepts any non-empty password, so the register and update
 * routes get this check in front (src/api/guards/admin-auth.ts).
 * Length first (NIST 800-63B style): 12 to 128 characters, no composition
 * rules, but a short list of obvious choices is refused.
 */
export const PASSWORD_MIN = 12
export const PASSWORD_MAX = 128

const COMMON = [
  "password",
  "passwort",
  "wachtwoord",
  "administrator",
  "medusa",
  "autocommerce",
  "qwertyuiop",
  "letmein",
  "welcome",
  "changeme",
  "123456789",
]

export type PasswordProblem =
  | "too_short"
  | "too_long"
  | "single_character"
  | "common"
  | "contains_email"

export function passwordProblem(
  password: unknown,
  email?: string
): PasswordProblem | null {
  if (typeof password !== "string" || password.length < PASSWORD_MIN) {
    return "too_short"
  }
  if (password.length > PASSWORD_MAX) return "too_long"
  if (new Set(password).size < 4) return "single_character"
  const lower = password.toLowerCase()
  if (COMMON.some((c) => lower.includes(c) && lower.length < c.length + 6)) {
    return "common"
  }
  const local = email?.split("@")[0]?.toLowerCase()
  if (local && local.length >= 4 && lower.includes(local)) {
    return "contains_email"
  }
  return null
}
