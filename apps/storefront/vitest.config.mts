import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
  test: {
    include: ["__tests__/**/*.test.{ts,tsx}"],
    environment: "node",
    // GPSR gate is fail closed (B168-11); fixtures carry no safety data.
    env: { STOREFRONT_GPSR_REQUIRED: "0" },
  },
})
