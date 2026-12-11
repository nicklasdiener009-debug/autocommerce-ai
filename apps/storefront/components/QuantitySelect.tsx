"use client"

/**
 * Quantity select that submits its form on change. The form's own submit
 * button keeps it working without JavaScript.
 */
export function QuantitySelect({
  defaultValue,
  max,
}: {
  defaultValue: number
  max: number
}) {
  return (
    <select
      name="quantity"
      defaultValue={String(defaultValue)}
      data-testid="cart-line-quantity"
      onChange={(event) => event.currentTarget.form?.requestSubmit()}
    >
      {Array.from({ length: max }, (_, i) => (
        <option key={i + 1} value={i + 1}>
          {i + 1}
        </option>
      ))}
      {defaultValue > max ? (
        <option value={defaultValue}>{defaultValue}</option>
      ) : null}
    </select>
  )
}
