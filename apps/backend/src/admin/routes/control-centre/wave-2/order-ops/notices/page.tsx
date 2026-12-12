import { Input, Text } from "@medusajs/ui"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useStoreScope } from "../../../../../lib/ac-hooks"
import { GLOBAL_SCOPE } from "../../../../../lib/ac-requests"
import { sendOrderNotice } from "../../../../../lib/ac-requests-b111"
import {
  CcShell,
  ConfirmButton,
  NeedStore,
  Section,
} from "../../../components/ac-ui"

const OrderNoticesPage = () => {
  const { t } = useTranslation()
  const [store] = useStoreScope()
  const storeId = store && store !== GLOBAL_SCOPE ? store : null
  const [notice, setNotice] = useState("")
  const [approval, setApproval] = useState("")
  const request = storeId
    ? sendOrderNotice(storeId, notice.trim(), approval.trim() || undefined)
    : null
  return (
    <CcShell page="orderOps">
      {!storeId ? (
        <NeedStore />
      ) : (
        <Section title={t("acControl.orderNotices.title")}>
          <div className="flex flex-wrap items-end gap-2">
            <Input
              size="small"
              aria-label={t("acControl.orderNotices.noticeId")}
              placeholder={t("acControl.orderNotices.noticeId")}
              value={notice}
              onChange={(e) => setNotice(e.target.value)}
            />
            <Input
              size="small"
              aria-label={t("acControl.orderNotices.approvalId")}
              placeholder={t("acControl.orderNotices.approvalId")}
              value={approval}
              onChange={(e) => setApproval(e.target.value)}
            />
            <ConfirmButton
              label={t("acControl.orderNotices.send")}
              disabled={!request}
              request={request}
            />
          </div>
          <Text size="xsmall" className="text-ui-fg-muted">
            {t("acControl.orderNotices.note")}
          </Text>
        </Section>
      )}
    </CcShell>
  )
}

export default OrderNoticesPage
