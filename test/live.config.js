import { defineConfig } from "vitest/config";

// Not part of `npm test`: `npm run live` alone names this file.
export default defineConfig({
  test: {
    include: ["test/live.ts"],
    environment: "edge-runtime",
    testTimeout: 120_000,
    disableConsoleIntercept: true,
    reporters: ["dot"],
  },
});
