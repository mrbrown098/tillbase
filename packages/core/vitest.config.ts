import { defineConfig } from "vitest/config";

// Tests open real database files and the Windows runners commit slowly (writes are fully synced), so a test
// that takes under a second on a laptop can pass 5 s on CI. A generous limit stops those false failures.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
});
