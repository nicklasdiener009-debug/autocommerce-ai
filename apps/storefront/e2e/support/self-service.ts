// Fixtures for the customer self-service journeys (AG-016-04). Orders are
// created in process (no Stripe checkout is needed to ask for a cancel or a
// return), the admin side goes through the real admin routes, and the double
// opt-in mail is read from the backend's local mail catcher file.
// Needs the backend env of the E2E job plus AC_E2E_FIXTURES=1,
// MARKETING_MAIL_CATCHER_FILE (= E2E_MAIL_CATCHER_FILE) and AC_ENVIRONMENT.
import { execFile, execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { expect, type BrowserContext } from "@playwright/test"
import { BACKEND_URL, PUBLISHABLE_KEY } from "./env"
import { adminLogin, type AdminSession } from "./admin"
import { diagFetch, markSeedFinished } from "./fetch-diagnostics"

const execFileAsync = promisify(execFile)

const BACKEND_DIR = join(__dirname, "..", "..", "..", "backend")

export const SERVICE_ENV_READY =
  process.env.AC_E2E_FIXTURES === "1" && !!process.env.E2E_MAIL_CATCHER_FILE

export type SeededOrder = {
  id: string
  display_id: number
  email: string
  order_ref: string
  token: string
  lines: { id: string; quantity: number }[]
}

let seq = 0
const uniq = () => `${Date.now().toString(36)}${(++seq).toString(36)}`

export const fakeEmail = (prefix: string) => `${prefix}-${uniq()}@example.test`

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON bodies of the e2e helpers are read by path
type Json = Record<string, any>

async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: Json }> {
  const res = await diagFetch(`${BACKEND_URL}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-publishable-api-key": PUBLISHABLE_KEY,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as Json,
  }
}

/** The sales channel (the store) that the E2E publishable key belongs to. */
export async function storeId(admin: AdminSession): Promise<string> {
  const r = await call(
    "GET",
    "/admin/api-keys?type=publishable&fields=id,token,*sales_channels",
    undefined,
    { authorization: `Bearer ${admin.token}` }
  )
  const key = (r.body.api_keys as Json[]).find(
    (k) => k.token === PUBLISHABLE_KEY
  )
  expect(key?.sales_channels?.length, "publishable key has one store").toBe(1)
  return key!.sales_channels[0].id as string
}

/** One synthetic order (2 + 1 units) with an order status link; paid = captured payment. */
export async function seedOrder(
  store: string,
  email: string,
  paid: boolean
): Promise<SeededOrder> {
  // Async on purpose: a blocking call would freeze this process's event loop
  // (and so its pooled keep-alive sockets) for the seconds the fixture takes.
  const { stdout: out } = await execFileAsync(
    "pnpm",
    [
      "exec",
      "medusa",
      "exec",
      "./integration-tests/fixtures/e2e-self-service-orders.ts",
      store,
      email,
      paid ? "1" : "0",
    ],
    { cwd: BACKEND_DIR, env: { ...process.env }, encoding: "utf8" }
  )
  markSeedFinished()
  const line = out.split("\n").find((l) => l.startsWith("E2E_ORDER="))
  if (!line) throw new Error("order fixture printed no order")
  return JSON.parse(line.slice("E2E_ORDER=".length)) as SeededOrder
}

/** The customer's order status link, as the storefront stores it (httpOnly cookie). */
export async function giveOrderLink(
  context: BrowserContext,
  order: SeededOrder
) {
  await context.addCookies([
    {
      name: `ac_order_${order.order_ref}`,
      value: order.token,
      domain: "localhost",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ])
}

export const proof = (o: SeededOrder, withToken = true) => ({
  display_id: o.display_id,
  email: o.email,
  ...(withToken ? { order_ref: o.order_ref, token: o.token } : {}),
})

/** Store-key calls of a customer (no admin). */
export const store = {
  post: (path: string, body: unknown) => call("POST", path, body),
}

export type Admins = {
  first: AdminSession
  second: AdminSession
  store: string
}

/** Two admin users: governed decisions need a second person (no self approval). */
export async function admins(): Promise<Admins> {
  const email = process.env.E2E_ADMIN_EMAIL!
  const password = process.env.E2E_ADMIN_PASSWORD!
  const approver = "e2e-approver@example.test"
  try {
    execFileSync(
      "pnpm",
      ["exec", "medusa", "user", "-e", approver, "-p", password],
      { cwd: BACKEND_DIR, env: { ...process.env }, stdio: "ignore" }
    )
  } catch {
    // The user exists from an earlier run.
  }
  const first = await adminLogin(email, password)
  const second = await adminLogin(approver, password)
  return { first, second, store: await storeId(first) }
}

export function adminCall(
  session: AdminSession,
  store: string,
  method: string,
  path: string,
  body?: unknown
) {
  return call(method, path, body, {
    authorization: `Bearer ${session.token}`,
    "x-ac-store-id": store,
  })
}

/**
 * A governed admin decision: the first call asks for an approval, a second
 * admin approves it, the repeat with the approval id runs.
 */
export async function decideWithApproval(
  a: Admins,
  path: string,
  body: Json
): Promise<{ status: number; body: Json }> {
  const first = await adminCall(a.first, a.store, "POST", path, body)
  expect(first.status, JSON.stringify(first.body)).toBe(403)
  expect(first.body.code).toBe("approval_required")
  const approval = first.body.approval_request_id as string
  const approved = await adminCall(
    a.second,
    a.store,
    "POST",
    `/admin/ac/governance/approvals/${approval}/decide`,
    { store_id: a.store, decision: "approved", reason_code: "within_policy" }
  )
  expect(approved.status, JSON.stringify(approved.body)).toBe(200)
  return adminCall(a.first, a.store, "POST", path, {
    ...body,
    approval_id: approval,
  })
}

/** Mails the backend's mock outbox wrote to the catcher file (subject key and token only). */
export function caughtMails(): Json[] {
  const file = process.env.E2E_MAIL_CATCHER_FILE
  if (!file || !existsSync(file)) return []
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Json)
}
