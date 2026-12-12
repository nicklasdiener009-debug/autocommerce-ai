import type { AcRequest } from "./ac-api"
import { seg } from "./ac-api"
import { STORE_HEADER } from "./ac-requests"

/** Resolutions an admin can complete from the screen, by request kind (modules/privacy-request/rules.ts). `export_provided` needs a generated export and stays API only. */
export const PRIVACY_COMPLETE_RESOLUTIONS = {
  deletion: ["contact_data_erased"],
  correction: ["corrected", "nothing_to_correct"],
} as const
export type PrivacyCompleteResolution =
  | "contact_data_erased"
  | "corrected"
  | "nothing_to_correct"

export const NOTICE_ID = /^[A-Za-z0-9_-]{1,128}$/

/** in_progress -> completed (admin user only); `corrected` needs the new email. */
export function completePrivacyRequest(
  store_id: string,
  id: string,
  resolution: PrivacyCompleteResolution,
  corrected_email?: string
): AcRequest {
  return {
    method: "POST",
    path: `/admin/ac/privacy-requests/${seg(id)}/complete`,
    body: {
      resolution,
      ...(resolution === "corrected" && corrected_email
        ? { corrected_email }
        : {}),
    },
    headers: { [STORE_HEADER]: store_id },
  }
}

/** Puts a denied, awaiting-approval or failed notice back and tries once (governance still decides). */
export function sendOrderNotice(
  store_id: string,
  notice_id: string,
  approval_id?: string
): AcRequest | null {
  if (!NOTICE_ID.test(notice_id)) return null
  if (approval_id && !NOTICE_ID.test(approval_id)) return null
  return {
    method: "POST",
    path: `/admin/ac/order-ops/notices/${seg(notice_id)}/send`,
    body: { store_id, ...(approval_id ? { approval_id } : {}) },
  }
}
