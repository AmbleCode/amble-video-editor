import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const directory = fileURLToPath(new URL("./", import.meta.url));

export default defineConfig({
  root: directory,
  test: {
    include: ["**/*.test.ts"],
    exclude: ["**/*.browser.test.*"],
    environment: "node",
    fileParallelism: false,
  },
});
