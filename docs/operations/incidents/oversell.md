# Alert: oversell (planned signal, SEV2)

**Meaning.** More units were sold than the supplier stock allows (race at checkout or stale stock).
**Who acts.** Admin, owner for customer messages.
**Safe first step.** Find the affected orders (`GET /admin/ac/exceptions` kind `inventory_shortage`). Check supplier stock for the item. If unavailable, cancel the unfulfilled order and refund in full (owner approves). Check why stock was stale (`stock_stale` alerts, supplier sync health).
**Do NOT.** Hand-edit stock levels, or let the order sit unfulfilled without telling the customer.
**Safe to ignore.** An item already restocked that the supplier will ship within the promised time.
Status: rule `oversell` fires on open `inventory_shortage` exceptions; reservations and checkout races are covered by the checkout-races integration spec.
