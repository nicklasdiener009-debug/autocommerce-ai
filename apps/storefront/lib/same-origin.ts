/**
 * Accept a form POST only when the browser says it is same-origin: either an
 * `Origin` header equal to the request origin, or, when a browser omits
 * Origin, `Sec-Fetch-Site: same-origin`. Requests with neither are refused.
 */
export function isSameOriginPost(
  headers: Headers,
  requestUrl: string
): boolean {
  const origin = headers.get("origin")
  if (origin) return origin === new URL(requestUrl).origin
  return headers.get("sec-fetch-site") === "same-origin"
}
