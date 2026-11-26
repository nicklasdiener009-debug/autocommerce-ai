import type { Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import type { OrderPageData } from "@/lib/order-page"
import { ForgetStaleCart } from "./ForgetStaleCart"
import { PaymentStatus } from "./PaymentStatus"
import { StatusMessage } from "./StatusMessage"

export function OrderStatusSection({
  locale,
  dict,
  data,
  showOrderLink,
}: {
  locale: Locale
  dict: Dictionary
  data: OrderPageData
  showOrderLink: boolean
}) {
  if (data.kind === "unavailable") {
    return (
      <StatusMessage tone="error" testId="backend-unavailable">
        <p>{dict.states.backendUnavailable}</p>
      </StatusMessage>
    )
  }
  return (
    <>
      {data.view === "paid" ? <ForgetStaleCart /> : null}
      <PaymentStatus
        locale={locale}
        dict={dict}
        view={data.view}
        order={data.order}
        orderLink={
          showOrderLink && data.ref ? `/${locale}/order/${data.ref}` : undefined
        }
      />
    </>
  )
}
