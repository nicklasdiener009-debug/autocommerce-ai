// Creates (or finds) the second E2E store, "store B", and prints its
// publishable API key token. CI helper for the E2E workflow (AG-007-10): the
// second storefront build needs the key at build time, so store B must exist
// before that build. POST /admin/ac/stores is keyed by name and idempotent;
// e2e/stores.spec.ts calls it again with the same values and gets the same
// store. Prints only the token (a publishable key is public by design; it is
// still masked in the workflow log).
//
// Env: MEDUSA_BACKEND_URL, E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD,
//      E2E_STORE_B_NAME (default "AutoCommerce E2E Store B"),
//      E2E_STOREFRONT_B_URL (default "http://localhost:8001")
const backend = process.env.MEDUSA_BACKEND_URL ?? "http://localhost:9000"
const email = process.env.E2E_ADMIN_EMAIL
const password = process.env.E2E_ADMIN_PASSWORD
const name = process.env.E2E_STORE_B_NAME ?? "AutoCommerce E2E Store B"
const storefrontUrl =
  process.env.E2E_STOREFRONT_B_URL ?? "http://localhost:8001"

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
const auth = { authorization: `Bearer ${token}` }

// Same body as storeB() in e2e/support/admin.ts; a difference answers 409
// store_exists. The single seeded stock location is used.
const created = await fetch(`${backend}/admin/ac/stores`, {
  method: "POST",
  headers: { ...auth, "content-type": "application/json" },
  body: JSON.stringify({
    name,
    market: "nl",
    locales: ["nl-NL"],
    storefront_url: storefrontUrl,
  }),
})
if (created.status !== 201 && created.status !== 200) {
  const body = await created.json().catch(() => ({}))
  console.error(
    `creating store B failed: HTTP ${created.status} ${body.code ?? ""}`
  )
  process.exit(1)
}
const { store } = await created.json()

const res = await fetch(
  `${backend}/admin/api-keys/${store.publishable_key_id}?fields=id,token,revoked_at`,
  { headers: auth }
)
if (!res.ok) {
  console.error(`reading store B's key failed: HTTP ${res.status}`)
  process.exit(1)
}
const { api_key: key } = await res.json()
if (!key?.token || key.revoked_at) {
  console.error("store B has no usable publishable key")
  process.exit(1)
}
process.stdout.write(key.token)
