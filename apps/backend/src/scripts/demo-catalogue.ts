/**
 * Synthetic demo catalogue for the seed (first-shopping-journey.md section 3).
 * All handles start with `demo-`. German is the base content; nl-NL and de-DE
 * translations are written to the Translation Module. Texts are hand-written
 * for this test store (review: needed by a native speaker before real use).
 * Images are local SVG placeholders served by the storefront at /demo/*.svg.
 * Prices are EUR including VAT (test configuration, D-021).
 */

type Text = { title: string; subtitle: string; description: string }
type Lang = { de: string; nl: string }

export type DemoProduct = {
  handle: string
  status: "published" | "draft"
  image: string
  de: Text
  nl: Text
  /** Option titles and values, keyed for the variants below. */
  options: (Lang & { values: (Lang & { key: string })[] })[]
  variants: {
    sku: string
    title: Lang
    options: string[]
    price: number
    stock: number
  }[]
}

const single = (sku: string, price: number, stock = 50) => ({
  options: [
    {
      de: "Ausführung",
      nl: "Uitvoering",
      values: [{ key: "std", de: "Standard", nl: "Standaard" }],
    },
  ],
  variants: [
    {
      sku,
      title: { de: "Standard", nl: "Standaard" },
      options: ["std"],
      price,
      stock,
    },
  ],
})

export const DEMO_PRODUCTS: DemoProduct[] = [
  {
    handle: "demo-mug",
    status: "published",
    image: "/demo/mug.svg",
    de: {
      title: "Demo-Tasse",
      subtitle: "Keramik, 300 ml",
      description:
        "Eine schlichte Tasse für den Testshop. Kein echtes Produkt, keine Lieferung.",
    },
    nl: {
      title: "Demo-mok",
      subtitle: "Keramiek, 300 ml",
      description:
        "Een eenvoudige mok voor de testwinkel. Geen echt product, geen levering.",
    },
    ...single("DEMO-MUG-STD", 12.95),
  },
  {
    handle: "demo-t-shirt",
    status: "published",
    image: "/demo/t-shirt.svg",
    de: {
      title: "Demo-T-Shirt",
      subtitle: "Baumwolle, unisex",
      description:
        "Ein T-Shirt für Tests mit Größe und Farbe. Kein echtes Produkt, keine Lieferung.",
    },
    nl: {
      title: "Demo-T-shirt",
      subtitle: "Katoen, unisex",
      description:
        "Een T-shirt om maat en kleur te testen. Geen echt product, geen levering.",
    },
    options: [
      {
        de: "Größe",
        nl: "Maat",
        values: [
          { key: "s", de: "S", nl: "S" },
          { key: "m", de: "M", nl: "M" },
          { key: "l", de: "L", nl: "L" },
        ],
      },
      {
        de: "Farbe",
        nl: "Kleur",
        values: [
          { key: "black", de: "Schwarz", nl: "Zwart" },
          { key: "white", de: "Weiß", nl: "Wit" },
        ],
      },
    ],
    variants: [
      {
        sku: "DEMO-TEE-S-BLK",
        title: { de: "S / Schwarz", nl: "S / Zwart" },
        options: ["s", "black"],
        price: 24.95,
        stock: 20,
      },
      {
        sku: "DEMO-TEE-M-BLK",
        title: { de: "M / Schwarz", nl: "M / Zwart" },
        options: ["m", "black"],
        price: 24.95,
        stock: 20,
      },
      {
        sku: "DEMO-TEE-L-BLK",
        title: { de: "L / Schwarz", nl: "L / Zwart" },
        options: ["l", "black"],
        price: 24.95,
        stock: 20,
      },
      {
        sku: "DEMO-TEE-S-WHT",
        title: { de: "S / Weiß", nl: "S / Wit" },
        options: ["s", "white"],
        price: 24.95,
        stock: 20,
      },
      {
        sku: "DEMO-TEE-M-WHT",
        title: { de: "M / Weiß", nl: "M / Wit" },
        options: ["m", "white"],
        price: 24.95,
        stock: 20,
      },
      // zero inventory: shown unavailable, cannot be added
      {
        sku: "DEMO-TEE-L-WHT",
        title: { de: "L / Weiß", nl: "L / Wit" },
        options: ["l", "white"],
        price: 24.95,
        stock: 0,
      },
    ],
  },
  {
    handle: "demo-tote-bag",
    status: "published",
    image: "/demo/tote-bag.svg",
    de: {
      title: "Demo-Stofftasche",
      subtitle: "Canvas, 38 × 42 cm",
      description:
        "Eine Stofftasche für den Testshop. Kein echtes Produkt, keine Lieferung.",
    },
    nl: {
      title: "Demo-draagtas",
      subtitle: "Canvas, 38 × 42 cm",
      description:
        "Een stoffen draagtas voor de testwinkel. Geen echt product, geen levering.",
    },
    ...single("DEMO-TOTE-STD", 14.5),
  },
  {
    handle: "demo-notebook",
    status: "published",
    image: "/demo/notebook.svg",
    de: {
      title: "Demo-Notizbuch",
      subtitle: "Liniert, 96 Seiten",
      description:
        "Ein Notizbuch in zwei Formaten für Tests. Kein echtes Produkt, keine Lieferung.",
    },
    nl: {
      title: "Demo-notitieboek",
      subtitle: "Gelinieerd, 96 pagina's",
      description:
        "Een notitieboek in twee formaten om te testen. Geen echt product, geen levering.",
    },
    options: [
      {
        de: "Format",
        nl: "Formaat",
        values: [
          { key: "a5", de: "A5", nl: "A5" },
          { key: "a6", de: "A6", nl: "A6" },
        ],
      },
    ],
    variants: [
      {
        sku: "DEMO-NOTE-A5",
        title: { de: "A5", nl: "A5" },
        options: ["a5"],
        price: 8.9,
        stock: 40,
      },
      {
        sku: "DEMO-NOTE-A6",
        title: { de: "A6", nl: "A6" },
        options: ["a6"],
        price: 6.9,
        stock: 40,
      },
    ],
  },
  {
    handle: "demo-water-bottle",
    status: "published",
    image: "/demo/water-bottle.svg",
    de: {
      title: "Demo-Trinkflasche",
      subtitle: "Edelstahl, 500 ml",
      description:
        "Eine Trinkflasche in zwei Farben für Tests. Kein echtes Produkt, keine Lieferung.",
    },
    nl: {
      title: "Demo-drinkfles",
      subtitle: "RVS, 500 ml",
      description:
        "Een drinkfles in twee kleuren om te testen. Geen echt product, geen levering.",
    },
    options: [
      {
        de: "Farbe",
        nl: "Kleur",
        values: [
          { key: "blue", de: "Blau", nl: "Blauw" },
          { key: "green", de: "Grün", nl: "Groen" },
        ],
      },
    ],
    variants: [
      {
        sku: "DEMO-BOTTLE-BLU",
        title: { de: "Blau", nl: "Blauw" },
        options: ["blue"],
        price: 19.95,
        stock: 30,
      },
      {
        sku: "DEMO-BOTTLE-GRN",
        title: { de: "Grün", nl: "Groen" },
        options: ["green"],
        price: 19.95,
        stock: 30,
      },
    ],
  },
  {
    handle: "demo-cap",
    status: "published",
    image: "/demo/cap.svg",
    de: {
      title: "Demo-Kappe",
      subtitle: "Verstellbar",
      description:
        "Eine Kappe für den Testshop. Kein echtes Produkt, keine Lieferung.",
    },
    nl: {
      title: "Demo-pet",
      subtitle: "Verstelbaar",
      description:
        "Een pet voor de testwinkel. Geen echt product, geen levering.",
    },
    ...single("DEMO-CAP-STD", 17),
  },
  {
    handle: "demo-socks",
    status: "published",
    image: "/demo/socks.svg",
    de: {
      title: "Demo-Socken",
      subtitle: "Baumwollmischung, 2 Paar",
      description:
        "Socken in zwei Größen für Tests. Kein echtes Produkt, keine Lieferung.",
    },
    nl: {
      title: "Demo-sokken",
      subtitle: "Katoenmix, 2 paar",
      description:
        "Sokken in twee maten om te testen. Geen echt product, geen levering.",
    },
    options: [
      {
        de: "Größe",
        nl: "Maat",
        values: [
          { key: "39-42", de: "39–42", nl: "39–42" },
          { key: "43-46", de: "43–46", nl: "43–46" },
        ],
      },
    ],
    variants: [
      {
        sku: "DEMO-SOCKS-3942",
        title: { de: "39–42", nl: "39–42" },
        options: ["39-42"],
        price: 9.95,
        stock: 60,
      },
      {
        sku: "DEMO-SOCKS-4346",
        title: { de: "43–46", nl: "43–46" },
        options: ["43-46"],
        price: 9.95,
        stock: 60,
      },
    ],
  },
  {
    // draft: must never appear in the store
    handle: "demo-poster",
    status: "draft",
    image: "/demo/poster.svg",
    de: {
      title: "Demo-Poster (Entwurf)",
      subtitle: "A2",
      description:
        "Ein Entwurf, der im Shop nie sichtbar sein darf. Er dient nur dazu zu prüfen, dass Produkte im Status Entwurf ausgeblendet bleiben.",
    },
    nl: {
      title: "Demo-poster (concept)",
      subtitle: "A2",
      description:
        "Een concept dat nooit zichtbaar mag zijn in de winkel. Het dient alleen om te controleren dat producten met de status concept verborgen blijven.",
    },
    ...single("DEMO-POSTER-STD", 11),
  },
]
