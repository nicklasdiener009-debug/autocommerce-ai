"use server"
// Server actions for the self-service pages. The order token never reaches
// the browser: it is read from the httpOnly order cookie here.
import { cookies } from "next/headers"
import { isLocale, type Locale } from "@/i18n/config"
import { isValidOrderRef, orderCookieName } from "./cookies"
import { BackendUnavailableError, storeFetch } from "./medusa/client"
import {
  buildServiceBody,
  outcomeFromResponse,
  parsePickedLines,
  parseServiceForm,
  readReturnLines,
  type LinesState,
  type ServiceKind,
  type ServiceOutcome,
  type ServiceState,
} from "./self-service"

const PATHS: Record<ServiceKind, string> = {
  cancel: "/store/ac/self-service/cancel-request",
  return: "/store/ac/self-service/return-request",
  privacy: "/store/ac/self-service/privacy-request",
  withdraw: "/store/ac/self-service/withdrawal-request",
}

function readLocale(formData: FormData): Locale {
  const value = formData.get("locale")
  return isLocale(value) ? value : "nl"
}

async function submit(
  kind: ServiceKind,
  formData: FormData
): Promise<ServiceState> {
  const locale = readLocale(formData)
  const parsed = parseServiceForm(kind, formData)
  if (Object.keys(parsed.fieldErrors).length > 0) {
    return {
      outcome: null,
      values: parsed.values,
      fieldErrors: parsed.fieldErrors,
    }
  }
  // The picker was shown: the customer must choose at least one unit.
  const picked =
    (kind === "return" || kind === "withdraw") &&
    formData.get("lines_loaded") === "1"
      ? parsePickedLines(formData.entries())
      : undefined
  if (picked && picked.length === 0) {
    return {
      outcome: null,
      values: parsed.values,
      fieldErrors: { lines: "no_items" },
    }
  }
  const proof = await orderProof(formData)
  let outcome: ServiceOutcome
  try {
    const res = await storeFetch<unknown>(PATHS[kind], {
      method: "POST",
      body: buildServiceBody(kind, parsed, proof, locale, picked),
      locale,
    })
    outcome = outcomeFromResponse(res)
  } catch (error) {
    if (!(error instanceof BackendUnavailableError)) throw error
    outcome = "unavailable"
  }
  // After a successful request the form starts empty again.
  return {
    outcome,
    values:
      outcome === "received" || outcome === "received_ack_pending"
        ? {}
        : parsed.values,
    fieldErrors: {},
  }
}

async function orderProof(formData: FormData) {
  const ref = formData.get("order_ref")
  const proof: { orderRef?: string; token?: string } = {}
  if (isValidOrderRef(ref)) {
    const token = (await cookies()).get(orderCookieName(ref))?.value
    if (token) {
      proof.orderRef = ref
      proof.token = token
    }
  }
  return proof
}

/** Asks the backend which units of the order can still be returned. */
export async function orderLinesAction(
  _prev: LinesState,
  formData: FormData
): Promise<LinesState> {
  const locale = readLocale(formData)
  const parsed = parseServiceForm("return", formData)
  if (parsed.fieldErrors.display_id || parsed.fieldErrors.email) {
    return { lines: null, outcome: "invalid" }
  }
  const proof = await orderProof(formData)
  try {
    const res = await storeFetch<unknown>(
      "/store/ac/self-service/order-lines",
      {
        method: "POST",
        body: {
          order: {
            display_id: parsed.display_id,
            email: parsed.email,
            ...(proof.orderRef && proof.token
              ? { order_ref: proof.orderRef, token: proof.token }
              : {}),
          },
        },
        locale,
      }
    )
    const outcome = outcomeFromResponse(res)
    if (outcome !== "received") return { lines: null, outcome }
    const lines = readReturnLines(res.data)
    return lines.length > 0
      ? { lines, outcome: null }
      : { lines: null, outcome: "not_found" }
  } catch (error) {
    if (!(error instanceof BackendUnavailableError)) throw error
    return { lines: null, outcome: "unavailable" }
  }
}

export async function cancelRequestAction(
  _prev: ServiceState,
  formData: FormData
): Promise<ServiceState> {
  return submit("cancel", formData)
}

export async function returnRequestAction(
  _prev: ServiceState,
  formData: FormData
): Promise<ServiceState> {
  return submit("return", formData)
}

export async function withdrawalRequestAction(
  _prev: ServiceState,
  formData: FormData
): Promise<ServiceState> {
  return submit("withdraw", formData)
}

export async function privacyRequestAction(
  _prev: ServiceState,
  formData: FormData
): Promise<ServiceState> {
  return submit("privacy", formData)
}

export type NewsletterState = {
  outcome: "received" | "invalid" | "rate_limited" | "unavailable" | null
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export async function newsletterSignupAction(
  _prev: NewsletterState,
  formData: FormData
): Promise<NewsletterState> {
  const locale = readLocale(formData)
  const raw = formData.get("newsletter_email")
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (!email || email.length > 254 || !EMAIL.test(email)) {
    return { outcome: "invalid" }
  }
  try {
    const res = await storeFetch<unknown>(
      "/store/ac/marketing/consent/signup",
      {
        method: "POST",
        body: { email, language: locale },
        locale,
      }
    )
    if (res.ok) return { outcome: "received" }
    if (res.status === 429) return { outcome: "rate_limited" }
    if (res.status === 400 && res.code === "invalid_request")
      return { outcome: "invalid" }
    return { outcome: "unavailable" }
  } catch (error) {
    if (error instanceof BackendUnavailableError)
      return { outcome: "unavailable" }
    throw error
  }
}
