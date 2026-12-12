// Signed order-status link from the order e-mails (AG-016-05). The mail links
// to /<locale>/order/<ref>/link?k=<token>; the route handler turns the token
// into the order cookie and redirects to the clean order URL, so the secret
// does not stay in the address bar, history or later referrers. The token is
// never validated here (the backend does): this only checks its shape.

const LINK_TOKEN = /^l1\.\d{1,12}\.[A-Za-z0-9_-]{43}$/

export function readLinkToken(value: unknown): string | null {
  return typeof value === "string" && LINK_TOKEN.test(value) ? value : null
}

/** The order page for a reference, always without the token. */
export const orderPath = (locale: string, ref: string) =>
  `/${locale}/order/${ref}`
