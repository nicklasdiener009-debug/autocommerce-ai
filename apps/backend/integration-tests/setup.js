const { MetadataStorage } = require("@medusajs/framework/mikro-orm/core")

MetadataStorage.clear()

// B170-04: the cart guard refuses a product without GPSR data. HTTP specs test
// money and carts on bare products, so they run with the switch off (never in
// production: gpsrRequired ignores it there). The guard itself is covered in
// src/lib/store-pricing/__tests__ and src/lib/product-safety with the gate on.
if (process.env.CATALOGUE_GPSR_REQUIRED === undefined)
  process.env.CATALOGUE_GPSR_REQUIRED = "0"
