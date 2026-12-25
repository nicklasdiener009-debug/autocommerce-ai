import Link from "next/link"
import { StatusMessage } from "@/components/StatusMessage"
import { localeTag, type Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import { fill } from "@/i18n/types"
import type {
  OrderActions,
  OrderReturn,
  OrderShipment,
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

/** The return path a customer can follow; rejected and cancelled show their text only. */
const PATH = [
  "in_review",
  "approved",
  "on_the_way",
  "received",
  "completed",
] as const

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
  returns,
  actions,
}: {
  locale: Locale
  dict: Dictionary
  orderRef: string
  shipments: OrderShipment[]
  returns?: OrderReturn[]
  actions?: OrderActions
}) {
  const t = dict.orderStatus
  const base = `/${locale}/order/${orderRef}/request`
  return (
    <>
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
                        {t.shipmentStatus[s.status] ?? s.status}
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
                      <span className="visually-hidden">
                        {" "}
                        ({t.opensInNewTab})
                      </span>
                    </a>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {returns && returns.length > 0 ? (
        <section
          className={styles.panel}
          data-testid="order-returns"
          aria-labelledby="returns-heading"
        >
          <h2 id="returns-heading">{t.returnsTitle}</h2>
          <ul className={styles.parcels}>
            {returns.map((r, index) => {
              const index5 = (PATH as readonly string[]).indexOf(r.step)
              const requested = day(r.requested_at, locale)
              const received = day(r.received_at, locale)
              const closed = day(r.closed_at, locale)
              return (
                <li
                  key={index}
                  className={styles.parcel}
                  data-testid="order-return"
                  data-step={r.step}
                >
                  <h3>{fill(t.returnNumber, { n: String(index + 1) })}</h3>
                  <p data-testid="return-step">{t.returnSteps[r.step]}</p>
                  {r.refund === "processing" || r.refund === "refunded" ? (
                    <p data-testid="return-refund">
                      {t.returnRefund[r.refund]}
                    </p>
                  ) : null}
                  <dl>
                    {requested ? (
                      <div>
                        <dt>{t.returnRequestedOn}</dt>
                        <dd>{requested}</dd>
                      </div>
                    ) : null}
                    {received ? (
                      <div>
                        <dt>{t.returnReceivedOn}</dt>
                        <dd>{received}</dd>
                      </div>
                    ) : null}
                    {closed ? (
                      <div>
                        <dt>{t.returnClosedOn}</dt>
                        <dd>{closed}</dd>
                      </div>
                    ) : null}
                  </dl>
                  {index5 >= 0 ? (
                    <ol
                      aria-label={t.returnProgress}
                      className={styles.parcels}
                      data-testid="return-progress"
                    >
                      {PATH.map((step, i) => (
                        <li
                          key={step}
                          aria-current={i === index5 ? "step" : undefined}
                          data-done={i <= index5 ? "true" : "false"}
                        >
                          {i === index5 ? (
                            <strong>{t.returnSteps[step]}</strong>
                          ) : (
                            t.returnSteps[step]
                          )}
                          {i === index5 ? (
                            <span className="visually-hidden">
                              {" "}
                              ({t.returnCurrentStep})
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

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
