const { loadEnv } = require("@medusajs/utils")
loadEnv("test", process.cwd())

module.exports = {
  transform: {
    // Admin pages (SSR render tests, B182-07): TSX with the automatic runtime.
    "^.+\\.tsx$": [
      "@swc/jest",
      {
        jsc: {
          parser: { syntax: "typescript", tsx: true },
          transform: { react: { runtime: "automatic" } },
        },
      },
    ],
    "^.+\\.[jt]s$": [
      "@swc/jest",
      {
        jsc: {
          parser: { syntax: "typescript", decorators: true },
        },
      },
    ],
  },
  testEnvironment: "node",
  moduleFileExtensions: ["js", "ts", "tsx", "json"],
  modulePathIgnorePatterns: ["dist/", "<rootDir>/.medusa/"],
  setupFiles: ["./integration-tests/setup.js"],
  // Coverage is measured (Jest's built-in istanbul, no extra dependency) when
  // a run passes --coverage: CI prints the text tables, nothing is uploaded.
  // Thresholds apply to the unit run only (below); see
  // docs/engineering/testing-strategy.md, "Coverage thresholds".
  collectCoverageFrom: [
    "src/**/*.{ts,js}",
    "!src/**/__tests__/**",
    "!src/**/migrations/**",
    "!src/admin/**",
  ],
  coverageReporters: ["text", "text-summary"],
  coverageDirectory: `coverage/${(process.env.TEST_TYPE || "all").replace(/:/g, "-")}`,
}

if (process.env.TEST_TYPE === "integration:http") {
  module.exports.testMatch = ["**/integration-tests/http/**/*.spec.[jt]s"]
} else if (process.env.TEST_TYPE === "integration:modules") {
  module.exports.testMatch = ["**/src/modules/*/__tests__/**/*.[jt]s"]
} else if (process.env.TEST_TYPE === "unit") {
  module.exports.testMatch = ["**/src/**/__tests__/**/*.unit.spec.[jt]s"]
  // R-032 (PROMPT-004 AG-004-02): money and order code, measured value
  // rounded down to the integer. Raise them when coverage rises; lowering one
  // needs a documented reason in testing-strategy.md.
  module.exports.coverageThreshold = {
    "./src/modules/stripe-checkout/": { lines: 98, branches: 99 },
    "./src/modules/order-access/": { lines: 100, branches: 96 },
    "./src/lib/checkout/": { lines: 100, branches: 100 },
    "./src/api/store/ac/": { lines: 100, branches: 99 },
    "./src/modules/notifications/": { lines: 99, branches: 95 },
    "./src/workflows/hooks/": { lines: 100, branches: 100 },
    "./src/subscribers/": { lines: 100, branches: 100 },
    "./src/jobs/": { lines: 100, branches: 100 },
  }
}
