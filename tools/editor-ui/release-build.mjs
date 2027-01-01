// Builds editor-web/ from a clean checkout of this repository: fetches the pinned editor commit
// into a temporary folder, installs its locked dependencies with scripts off and runs build.mjs.
// The release workflows call this before packaging.
//
//   node app/extensions/video-editor/tools/editor-ui/release-build.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pin = JSON.parse(readFileSync(path.join(here, "upstream.json"), "utf8"));
const checkout = mkdtempSync(path.join(os.tmpdir(), "amble-editor-source-"));
const run = (command, args, options = {}) =>
  execFileSync(command, args, { stdio: "inherit", cwd: checkout, ...options });

try {
  run("git", ["init", "--quiet"]);
  run("git", ["remote", "add", "origin", pin.repository]);
  run("git", ["config", "remote.origin.promisor", "true"]);
  run("git", ["config", "remote.origin.partialclonefilter", "blob:none"]);
  run("git", ["sparse-checkout", "set", "--no-cone", "--stdin"], {
    input: "/*\n!/apps/web/public/demos/\n",
    stdio: ["pipe", "inherit", "inherit"],
  });
  run("git", ["fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", pin.commit]);
  run("git", ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
  // npx is a command script on Windows, which only a shell can start. Every word here is fixed.
  run("npx", ["--yes", `pnpm@${pin.pnpm}`, "install", "--frozen-lockfile", "--ignore-scripts"], {
    shell: process.platform === "win32",
  });
  run(process.execPath, [path.join(here, "build.mjs"), "--upstream", checkout]);
} finally {
  rmSync(checkout, { recursive: true, force: true, maxRetries: 3 });
}
