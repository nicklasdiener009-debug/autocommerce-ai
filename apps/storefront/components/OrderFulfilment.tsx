import Link from "next/link"
import { StatusMessage } from "@/components/StatusMessage"
import { localeTag, type Locale } from "@/i18n/config"
import type { Dictionary } from "@/i18n/types"
import type { OrderActions, OrderShipment } from "@/lib/medusa/types"
import {
  safeTrackingUrl,
  shipmentProgress,
  TIMELINE_STEPS,
} from "@/lib/order-tracking"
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

/** Status timeline for one parcel (B139-05): an ordered list, steps marked done or current. */
function Timeline({
  dict,
  shipment,
}: {
  dict: Dictionary
  shipment: OrderShipment
}) {
  const t = dict.orderStatus
  const p = shipmentProgress(shipment)
  return (
    <ol
      className={styles.timeline}
      aria-label={t.timelineLabel}
      data-testid="shipment-timeline"
      data-reached={TIMELINE_STEPS[p.reached]}
      data-problem={p.problem ? "true" : undefined}
    >
      {TIMELINE_STEPS.map((step, i) => {
        const state =
          i < p.reached || (i === p.reached && p.delivered)
            ? "done"
            : i === p.reached
              ? "current"
              : "todo"
        return (
          <li
            key={step}
            className={styles.step}
            data-state={state}
            aria-current={state === "current" ? "step" : undefined}
          >
            <span className={styles.dot} aria-hidden="true" />
            <span>{t.timelineSteps[step]}</span>
            {state === "todo" ? null : (
              <span className="visually-hidden">
                {" "}
                ({state === "done" ? t.stepDone : t.stepCurrent})
              </span>
            )}
          </li>
        )
      })}
    </ol>
  )
}

/**
 * Shipments with tracking and the entry points to cancel or return (AG-016-05).
 * The backend decides what is offered (`actions`); this only shows it. Tracking
 * links arrive https-only, open without a referrer, and lose any query
 * parameter that may carry personal data (B139-05).
 */
export function OrderFulfilment({
  locale,
  dict,
  orderRef,
  shipments,
  actions,
}: {
  locale: Locale
  dict: Dictionary
  orderRef: string
  shipments: OrderShipment[]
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
              const progress = shipmentProgress(s)
              const trackingUrl = safeTrackingUrl(s.tracking_url)
              return (
                <li
                  key={index}
                  className={styles.parcel}
                  data-testid="shipment"
                  data-status={s.status}
                >
                  <Timeline dict={dict} shipment={s} />
                  {progress.delivered ? (
                    <StatusMessage tone="success" testId="delivered-notice">
                      <p>{t.deliveredNotice}</p>
                    </StatusMessage>
                  ) : progress.problem ? (
                    <StatusMessage tone="warning" testId="delivery-problem">
                      <p>{t.deliveryProblem}</p>
                    </StatusMessage>
                  ) : null}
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
                  {trackingUrl ? (
                    <a
                      href={trackingUrl}
                      rel="noopener noreferrer nofollow"
                      referrerPolicy="no-referrer"
                      target="_blank"
                      className={`button button-secondary ${styles.track}`}
                      data-testid="track-parcel"
                    >
                      {t.trackParcel}
                      {s.carrier ? ` (${s.carrier})` : null}
                      <span className="visually-hidden">
                        {" "}
                        ({t.opensNewWindow})
                      </span>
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
