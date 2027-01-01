import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const directory = fileURLToPath(new URL("./", import.meta.url));

export default defineConfig({
  root: directory,
  test: {
    include: ["**/*.test.ts"],
    // Keep vitest's default exclusions (node_modules, dist, ...): replacing the list would
    // also run the tests of every installed dependency.
    exclude: [...configDefaults.exclude, "**/*.browser.test.*"],
    environment: "node",
    fileParallelism: false,
    // Some suites load the vendored speech runtime or build every template; give them room on
    // a busy machine instead of failing on the 5 second default.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
