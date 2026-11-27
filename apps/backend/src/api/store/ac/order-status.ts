/** Masks an email as a***@example.com (first-shopping-journey.md section 7). */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email || !email.includes("@")) {
    return null
  }
  const at = email.lastIndexOf("@")
  return `${email.slice(0, 1)}***@${email.slice(at + 1)}`
}
