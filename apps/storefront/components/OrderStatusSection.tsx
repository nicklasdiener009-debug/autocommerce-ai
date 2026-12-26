import Link from "next/link"
import type { Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import type { OrderPageData } from "@/lib/order-page"
import { OrderFulfilment } from "./OrderFulfilment"
import { ForgetStaleCart } from "./ForgetStaleCart"
import { PaymentStatus } from "./PaymentStatus"
import { RetryButton } from "./RetryButton"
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
      <section data-state="unavailable" data-testid="status-unavailable">
        <h1>{dict.payment.unavailableTitle}</h1>
        <StatusMessage tone="warning" testId="backend-unavailable">
          <p>{dict.payment.unavailableText}</p>
        </StatusMessage>
        <RetryButton
          label={dict.states.retry}
          busyLabel={dict.payment.checking}
        />
      </section>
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
      {data.view === "paid" && !showOrderLink && data.ref && data.shipments ? (
        <OrderFulfilment
          locale={locale}
          dict={dict}
          orderRef={data.ref}
          shipments={data.shipments}
          returns={data.returns}
          actions={data.actions}
        />
      ) : data.view === "paid" && data.ref ? (
        <nav
          aria-label={dict.statusLinks.heading}
          data-testid="order-service-links"
        >
          <p>{dict.statusLinks.heading}</p>
          <ul>
            <li>
              <a
                href={`/${locale}/order/${data.ref}/invoice`}
                data-testid="invoice-link"
              >
                {dict.statusLinks.invoice}
              </a>
            </li>
            <li>
              <Link href={`/${locale}/service/cancel?order=${data.ref}`}>
                {dict.statusLinks.cancel}
              </Link>
            </li>
            <li>
              <Link href={`/${locale}/service/return?order=${data.ref}`}>
                {dict.statusLinks.returnOrder}
              </Link>
            </li>
            <li>
              <Link
                href={`/${locale}/service/withdraw?order=${data.ref}`}
                data-testid="status-withdraw"
              >
                {dict.statusLinks.withdraw}
              </Link>
            </li>
          </ul>
        </nav>
      ) : null}
    </>
  )
}
