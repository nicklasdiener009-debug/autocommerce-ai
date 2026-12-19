// Synthetic Store API fixtures (shapes as returned by Medusa 2.23.0). Not real data.
import type { OrderSummary, StoreCart, StoreProduct } from "@/lib/medusa/types"

// Fixtures carry valid GPSR safety information (B168-11); the gate stays on.
export const GPSR_METADATA = {
  ac_safety: {
    manufacturer: {
      name: "Example Maker BV",
      address: "1 Teststraat, Utrecht",
      contact: "safety@maker.example.test",
      country: "NL",
    },
    warnings: {
      "de-DE": "Nicht für Kinder unter 3 Jahren.",
      "nl-NL": "Niet voor kinderen onder 3 jaar.",
    },
  },
}

export const mugProduct: StoreProduct = {
  id: "prod_mug",
  handle: "demo-mug",
  metadata: GPSR_METADATA,
  title: "Mok",
  subtitle: "Keramiek",
  description: "Een eenvoudige demomok.",
  thumbnail: "/demo/mug.svg",
  images: [{ id: "img_1", url: "http://localhost:8000/demo/mug.svg" }],
  options: [
    {
      id: "opt_default",
      title: "Standaard",
      values: [{ id: "v1", value: "Standaard" }],
    },
  ],
  variants: [
    {
      id: "variant_mug",
      title: "Standaard",
      sku: "DEMO-MUG",
      manage_inventory: true,
      allow_backorder: false,
      inventory_quantity: 5,
      options: [{ id: "ov1", value: "Standaard", option_id: "opt_default" }],
      calculated_price: { calculated_amount: 12.5, currency_code: "eur" },
    },
  ],
}

export const shirtProduct: StoreProduct = {
  id: "prod_shirt",
  handle: "demo-t-shirt",
  metadata: GPSR_METADATA,
  title: "T-shirt",
  subtitle: null,
  description: "Demo-T-shirt in twee maten en twee kleuren.",
  thumbnail: "/demo/t-shirt.svg",
  images: [],
  options: [
    {
      id: "opt_size",
      title: "Maat",
      values: [
        { id: "s", value: "S" },
        { id: "m", value: "M" },
      ],
    },
    {
      id: "opt_colour",
      title: "Kleur",
      values: [
        { id: "r", value: "Rood" },
        { id: "b", value: "Blauw" },
      ],
    },
  ],
  variants: [
    {
      id: "variant_s_red",
      title: "S / Rood",
      sku: "DEMO-TS-S-R",
      manage_inventory: true,
      inventory_quantity: 0,
      options: [
        { id: "a", value: "S", option_id: "opt_size" },
        { id: "b", value: "Rood", option_id: "opt_colour" },
      ],
      calculated_price: {
        calculated_amount: 20,
        calculated_amount_with_tax: 20,
        currency_code: "eur",
      },
    },
    {
      id: "variant_m_blue",
      title: "M / Blauw",
      sku: "DEMO-TS-M-B",
      manage_inventory: true,
      inventory_quantity: 3,
      options: [
        { id: "c", value: "M", option_id: "opt_size" },
        { id: "d", value: "Blauw", option_id: "opt_colour" },
      ],
      calculated_price: { calculated_amount: 22, currency_code: "eur" },
    },
  ],
}

export const cartFixture: StoreCart = {
  id: "cart_01TEST",
  region_id: "reg_nl",
  currency_code: "eur",
  items: [
    {
      id: "item_1",
      title: "Standaard",
      product_title: "Mok",
      product_id: "prod_mug",
      product_handle: "demo-mug",
      variant_id: "variant_mug",
      variant_title: "Standaard",
      thumbnail: "http://localhost:8000/demo/mug.svg",
      quantity: 2,
      unit_price: 12.5,
      subtotal: 25,
      total: 25,
    },
  ],
  shipping_methods: [],
  item_subtotal: 25,
  subtotal: 25,
  shipping_total: 0,
  tax_total: 4.34,
  // Deliberately not 25: the storefront must show the backend total as is.
  total: 25.01,
}

export const orderFixture: OrderSummary = {
  display_id: 1001,
  created_at: "2026-11-26T12:00:00.000Z",
  items: [
    {
      title: "Mok",
      variant_title: "Standaard",
      quantity: 2,
      unit_price: 12.5,
      total: 25,
    },
  ],
  subtotal: 25,
  shipping_total: 0,
  tax_total: 4.34,
  total: 25,
  currency_code: "eur",
  shipping_address: {
    first_name: "Test",
    last_name: "Klant",
    city: "Utrecht",
    country_code: "nl",
  },
  email: "t***@example.com",
}
