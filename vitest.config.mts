import { defineConfig } from "vitest/config";
import os from "node:os";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "node", testTimeout: 30000, include: ["tests/**/*.test.ts"],
    // Tests must not leave a session key or uploads in the project's own data folder.
    env: { DATA_DIR: path.join(os.tmpdir(), "kaisen-test-data") },
  },
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
});
