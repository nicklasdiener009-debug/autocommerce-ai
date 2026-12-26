// One shared key type for every customer-facing string (contract section 8).
// `nl.ts` and `de.ts` are typed as `Dictionary`, so a missing or extra key
// fails `tsc`. Placeholders use `{name}` and are filled with `fill()`.

export interface Dictionary {
  meta: {
    siteName: string
    homeTitle: string
    homeDescription: string
    cartTitle: string
    checkoutTitle: string
    orderTitle: string
    cancelTitle: string
    returnTitle: string
    privacyTitle: string
    withdrawTitle: string
  }
  chooser: {
    title: string
    intro: string
    enter: string
    market: string
    suggested: string
  }
  banner: {
    text: string
  }
  /**
   * EU legal wording. PLACEHOLDERS ONLY (market-and-checkout-rules.md): the
   * real texts come from counsel before any live launch. `draftNote`
   * must start with the placeholder marker; nothing here is legal advice.
   */
  legal: {
    imprint: string
    privacy: string
    terms: string
    withdrawal: string
    orderWithObligation: string
    withdrawalFormLink: string
    shipping: string
    cookies: string
    draftNote: string
    sellerIncompleteNote: string
    checkoutIntro: string
    checkoutPricesNote: string
    checkoutWithdrawalNote: string
    checkoutLinksIntro: string
    pageBack: string
  }
  nav: {
    skipToContent: string
    primary: string
    home: string
    cart: string
    language: string
    languageCurrent: string
    switchTo: string
    ownLanguageName: string
  }
  footer: {
    demoNote: string
    pricesNote: string
    serviceNav: string
    cancelLink: string
    returnLink: string
    privacyLink: string
    withdrawLink: string
  }
  newsletterSignup: {
    heading: string
    label: string
    hint: string
    submit: string
    submitting: string
    received: string
    invalid: string
    rateLimited: string
    unavailable: string
  }
  service: {
    hubTitle: string
    orderProofHint: string
    cancelTitle: string
    cancelIntro: string
    returnTitle: string
    returnIntro: string
    withdrawTitle: string
    withdrawIntro: string
    withdrawConfirm: string
    name: string
    loadItems: string
    loadingItems: string
    pickerHint: string
    pickerLegend: string
    item: string
    pickedOf: string
    privacyTitle: string
    privacyIntro: string
    orderNumber: string
    orderNumberHint: string
    email: string
    emailHint: string
    reason: string
    message: string
    messageHint: string
    optional: string
    requestKind: string
    kindAccess: string
    kindDeletion: string
    submit: string
    submitting: string
    errorSummary: string
    backToStatus: string
    backToShop: string
    reasons: {
      changed_mind: string
      ordered_by_mistake: string
      delivery_too_slow: string
      damaged: string
      defective: string
      wrong_item: string
      not_as_described: string
      late_delivery: string
      other: string
    }
    fieldErrors: {
      required: string
      invalid_email: string
      invalid_order_number: string
      no_items: string
    }
    outcomes: {
      cancelReceived: string
      returnReceived: string
      withdrawReceived: string
      withdrawReceivedPending: string
      privacyReceived: string
      notFound: string
      notCancellable: string
      alreadyRequested: string
      rateLimited: string
      invalid: string
      unavailable: string
    }
  }
  statusLinks: {
    heading: string
    cancel: string
    returnOrder: string
    withdraw: string
    invoice: string
  }
  states: {
    loading: string
    backendUnavailable: string
    retry: string
  }
  catalogue: {
    heading: string
    intro: string
    empty: string
    fromPrice: string
    soldOut: string
    priceUnavailable: string
  }
  product: {
    addToCart: string
    adding: string
    added: string
    viewCart: string
    unavailable: string
    unavailableHint: string
    inStock: string
    chooseOption: string
    optionLegend: string
    quantity: string
    inclVat: string
    backToCatalogue: string
    imageAlt: string
    safetyHeading: string
    safetyManufacturer: string
    safetyResponsible: string
    safetyWarnings: string
    safetyIdentifiers: string
    addError: string
    addUnavailable: string
    addPaymentPending: string
    quantityLimitReached: string
  }
  cart: {
    title: string
    empty: string
    emptyCta: string
    product: string
    unitPrice: string
    quantity: string
    lineTotal: string
    quantityFor: string
    updateQuantity: string
    updateQuantityFor: string
    remove: string
    removeItem: string
    summary: string
    subtotal: string
    shipping: string
    shippingAtCheckout: string
    freeShippingHint: string
    tax: string
    total: string
    inclVatNote: string
    checkout: string
    continueShopping: string
    resetNotice: string
    updateError: string
    paymentPending: string
    reload: string
    maxQuantityHint: string
  }
  checkout: {
    title: string
    intro: string
    contactLegend: string
    addressLegend: string
    email: string
    emailHint: string
    firstName: string
    lastName: string
    address1: string
    address2: string
    optional: string
    postalCode: string
    postalCodeHint: string
    city: string
    country: string
    countryName: string
    countryFixedHint: string
    billingNote: string
    submit: string
    submitting: string
    summary: string
    shippingMethod: string
    testPaymentNote: string
    emptyCart: string
    errorSummary: string
    errors: {
      required: string
      invalid_email: string
      invalid_postal_code: string
      invalid_cart: string
      cart_completed: string
      missing_field: string
      invalid_address: string
      unsupported_country: string
      item_unavailable: string
      no_shipping_method: string
      payment_pending: string
      price_changed: string
      below_store_price: string
      rate_limited: string
      store_not_active: string
      store_misconfigured: string
      product_not_available: string
      generic: string
      backend_unavailable: string
    }
  }
  payment: {
    pendingTitle: string
    pendingText: string
    pendingStalled: string
    checkAgain: string
    checking: string
    paidTitle: string
    paidText: string
    orderNumber: string
    orderDate: string
    shipTo: string
    email: string
    bookmarkHint: string
    failedTitle: string
    failedText: string
    expiredTitle: string
    expiredText: string
    canceledTitle: string
    canceledText: string
    needsAttentionTitle: string
    needsAttentionText: string
    noAccessTitle: string
    unavailableTitle: string
    unavailableText: string
    noAccessText: string
    backToCart: string
    backToShop: string
    items: string
  }
  orderStatus: {
    shipmentsTitle: string
    notShippedYet: string
    parcel: string
    carrier: string
    trackingNumber: string
    trackParcel: string
    opensInNewTab: string
    expectedDelivery: string
    deliveredOn: string
    shipmentStatus: Record<string, string>
    returnsTitle: string
    returnNumber: string
    returnRequestedOn: string
    returnReceivedOn: string
    returnClosedOn: string
    returnSteps: Record<string, string>
    returnProgress: string
    returnCurrentStep: string
    returnRefund: { processing: string; refunded: string }
    requestsTitle: string
    cancelCta: string
    returnCta: string
    cancellationRequested: string
    backToOrder: string
    cancelTitle: string
    cancelIntro: string
    returnTitle: string
    returnIntro: string
    emailLabel: string
    emailHint: string
    reasonLabel: string
    submit: string
    cancelReasons: Record<string, string>
    returnReasons: Record<string, string>
    results: Record<string, string>
  }
  newsletter: {
    title: string
    intro: string
    confirm: string
    successTitle: string
    successText: string
    invalidTitle: string
    invalidText: string
    rateLimitedTitle: string
    rateLimitedText: string
    unavailableTitle: string
    unavailableText: string
    backToShop: string
  }
  countries: {
    nl: string
    de: string
  }
  cancelled: {
    title: string
    text: string
    backToCart: string
  }
  notFound: {
    title: string
    text: string
    backHome: string
  }
  error: {
    title: string
    text: string
    retry: string
    backHome: string
  }
}

/** Replace `{name}` placeholders. Unknown placeholders are left as they are. */
export function fill(
  template: string,
  values: Record<string, string | number>
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match
  )
}
