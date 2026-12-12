import {
  completeBody,
  emptyBody,
} from "../../../api/admin/ac/privacy-requests/shared"
import { sendBody } from "../../../api/admin/ac/order-ops/shared"
import { RESOLUTIONS_BY_KIND } from "../../../modules/privacy-request/rules"
import {
  completePrivacyRequest,
  PRIVACY_COMPLETE_RESOLUTIONS,
  sendOrderNotice,
} from "../ac-requests-b111"

describe("privacy complete and notice send requests", () => {
  it("complete bodies pass the backend schema and store header", () => {
    for (const [res, email] of [
      ["contact_data_erased", undefined],
      ["nothing_to_correct", undefined],
      ["corrected", "new@example.com"],
    ] as const) {
      const r = completePrivacyRequest("store_1", "pr_1", res, email)
      expect(r.path).toBe("/admin/ac/privacy-requests/pr_1/complete")
      expect(r.headers).toEqual({ "x-ac-store-id": "store_1" })
      expect(completeBody.safeParse(r.body).success).toBe(true)
    }
    expect(emptyBody.safeParse({}).success).toBe(true)
  })

  it("drops a stray email unless the resolution is corrected", () => {
    const r = completePrivacyRequest("s", "p", "contact_data_erased", "a@b.nl")
    expect(r.body).toEqual({ resolution: "contact_data_erased" })
  })

  it("screen resolutions match the kinds the backend closes", () => {
    expect(PRIVACY_COMPLETE_RESOLUTIONS.deletion).toEqual(
      RESOLUTIONS_BY_KIND.deletion
    )
    expect(PRIVACY_COMPLETE_RESOLUTIONS.correction).toEqual(
      RESOLUTIONS_BY_KIND.correction
    )
  })

  it("notice send matches the backend schema; bad ids send nothing", () => {
    const r = sendOrderNotice("store_1", "ntc_1", "apr_1")!
    expect(r.path).toBe("/admin/ac/order-ops/notices/ntc_1/send")
    expect(sendBody.safeParse(r.body).success).toBe(true)
    expect(sendOrderNotice("store_1", "ntc_1")!.body).toEqual({
      store_id: "store_1",
    })
    expect(sendOrderNotice("store_1", "")).toBeNull()
    expect(sendOrderNotice("store_1", "a/../b")).toBeNull()
    expect(sendOrderNotice("store_1", "n1", "bad id")).toBeNull()
  })
})
