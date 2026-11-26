import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@antigravity-plugins/shared/hook-io": path.resolve(
        __dirname,
        "packages/shared/src/hook-io.ts"
      ),
      "@antigravity-plugins/shared/jev-client": path.resolve(
        __dirname,
        "packages/shared/src/jev-client.ts"
      ),
      "@antigravity-plugins/shared": path.resolve(
        __dirname,
        "packages/shared/src/index.ts"
      ),
    },
  },
  test: {
    include: ["plugins/*/tests/**/*.test.ts", "packages/*/tests/**/*.test.ts"],
    environment: "node",
  },
});
