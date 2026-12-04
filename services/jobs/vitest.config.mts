import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "server-only": path.resolve(import.meta.dirname, "tests/server-only-stub.ts"),
    },
  },
  // Each suite boots its own embedded Postgres (WASM) and runs migrations in setup, which can take well over
  // vitest's default 10 s hook limit when several suites start in parallel.
  test: { include: ["tests/**/*.test.ts"], testTimeout: 60000, hookTimeout: 60000 },
});
