// Prints the publishable API key token of the seeded demo sales channel.
// CI helper for the E2E workflow: the storefront build needs the key, and the
// seed script creates it, so we read it back through the standard Medusa
// Admin API with a CI-only admin user. Prints only the token (a publishable
// key is public by design; it is still masked in the workflow log).
//
// Env: MEDUSA_BACKEND_URL, E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD,
//      E2E_SALES_CHANNEL (default "AutoCommerce Demo")
const backend = process.env.MEDUSA_BACKEND_URL ?? "http://localhost:9000"
const email = process.env.E2E_ADMIN_EMAIL
const password = process.env.E2E_ADMIN_PASSWORD
const channel = process.env.E2E_SALES_CHANNEL ?? "AutoCommerce Demo"

if (!email || !password) {
  console.error("E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD are required")
  process.exit(2)
}

const login = await fetch(`${backend}/auth/user/emailpass`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email, password }),
})
if (!login.ok) {
  console.error(`admin login failed: HTTP ${login.status}`)
  process.exit(1)
}
const { token } = await login.json()

const res = await fetch(
  `${backend}/admin/api-keys?type=publishable&limit=50&fields=id,title,token,revoked_at,*sales_channels`,
  { headers: { authorization: `Bearer ${token}` } }
)
if (!res.ok) {
  console.error(`listing api keys failed: HTTP ${res.status}`)
  process.exit(1)
}
const { api_keys: keys } = await res.json()
const matches = keys.filter(
  (k) =>
    !k.revoked_at && (k.sales_channels ?? []).some((sc) => sc.name === channel)
)
if (matches.length !== 1) {
  console.error(
    `expected exactly one publishable key for sales channel "${channel}", found ${matches.length}`
  )
  process.exit(1)
}
process.stdout.write(matches[0].token)
