import Link from "next/link"
import { StatusMessage } from "@/components/StatusMessage"
import { localeTag, type Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import type {
  OrderActions,
  OrderShipment,
  RefundState,
  ReturnState,
} from "@/lib/medusa/types"
import styles from "./OrderFulfilment.module.css"

function day(iso: string | null, locale: Locale): string | null {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? null
    : new Intl.DateTimeFormat(localeTag[locale], { dateStyle: "long" }).format(
        d
      )
}

/**
 * Shipments with tracking and the entry points to cancel or return (AG-016-05).
 * The backend decides what is offered (`actions`); this only shows it. Tracking
 * links arrive https-only and open without a referrer.
 */
export function OrderFulfilment({
  locale,
  dict,
  orderRef,
  shipments,
  actions,
  returnState,
  refundState,
}: {
  locale: Locale
  dict: Dictionary
  orderRef: string
  shipments: OrderShipment[]
  actions?: OrderActions
  returnState?: ReturnState | null
  refundState?: RefundState | null
}) {
  const t = dict.orderStatus
  const base = `/${locale}/order/${orderRef}/request`
  return (
    <>
      {returnState || refundState ? (
        <section
          className={styles.panel}
          data-testid="order-aftersales"
          aria-labelledby="aftersales-heading"
        >
          <h2 id="aftersales-heading">{t.aftersalesTitle}</h2>
          {returnState ? (
            <StatusMessage tone="info" testId="return-state">
              <p>{t.returnState[returnState]}</p>
            </StatusMessage>
          ) : null}
          {refundState ? (
            <StatusMessage
              tone={refundState === "refunded" ? "success" : "info"}
              testId="refund-state"
            >
              <p>{t.refundState[refundState]}</p>
            </StatusMessage>
          ) : null}
        </section>
      ) : null}
      <section
        className={styles.panel}
        data-testid="order-shipments"
        aria-labelledby="shipments-heading"
      >
        <h2 id="shipments-heading">{t.shipmentsTitle}</h2>
        {shipments.length === 0 ? (
          <p data-testid="no-shipments">{t.notShippedYet}</p>
        ) : (
          <ul className={styles.parcels}>
            {shipments.map((s, index) => {
              const expected = day(s.estimated_delivery, locale)
              const delivered = day(s.delivered_at, locale)
              return (
                <li
                  key={index}
                  className={styles.parcel}
                  data-testid="shipment"
                  data-status={s.status}
                >
                  <dl>
                    <div>
                      <dt>{t.parcel}</dt>
                      <dd data-testid="shipment-status">
                        {t.shipmentStatus[s.status] ?? t.shipmentStatusUnknown}
                      </dd>
                    </div>
                    {s.carrier ? (
                      <div>
                        <dt>{t.carrier}</dt>
                        <dd>{s.carrier}</dd>
                      </div>
                    ) : null}
                    {s.tracking_number ? (
                      <div>
                        <dt>{t.trackingNumber}</dt>
                        <dd data-testid="tracking-number">
                          {s.tracking_number}
                        </dd>
                      </div>
                    ) : null}
                    {delivered ? (
                      <div>
                        <dt>{t.deliveredOn}</dt>
                        <dd>{delivered}</dd>
                      </div>
                    ) : expected ? (
                      <div>
                        <dt>{t.expectedDelivery}</dt>
                        <dd>{expected}</dd>
                      </div>
                    ) : null}
                  </dl>
                  {s.tracking_url ? (
                    <a
                      href={s.tracking_url}
                      rel="noopener noreferrer nofollow"
                      referrerPolicy="no-referrer"
                      target="_blank"
                      className="button button-secondary"
                      data-testid="track-parcel"
                    >
                      {t.trackParcel}
                    </a>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {actions &&
      (actions.can_cancel ||
        actions.can_return ||
        actions.cancellation_requested) ? (
        <section
          className={styles.panel}
          data-testid="order-requests"
          aria-labelledby="requests-heading"
        >
          <h2 id="requests-heading">{t.requestsTitle}</h2>
          {actions.cancellation_requested ? (
            <StatusMessage tone="info" testId="cancellation-requested">
              <p>{t.cancellationRequested}</p>
            </StatusMessage>
          ) : null}
          <p className={styles.actions}>
            {actions.can_cancel ? (
              <Link
                href={`${base}/cancel`}
                className="button button-secondary"
                data-testid="request-cancel"
              >
                {t.cancelCta}
              </Link>
            ) : null}
            {actions.can_return ? (
              <Link
                href={`${base}/return`}
                className="button button-secondary"
                data-testid="request-return"
              >
                {t.returnCta}
              </Link>
            ) : null}
          </p>
        </section>
      ) : null}
    </>
  )
}
