// Checks out a release commit as Windows would (converting line endings if Git were allowed to), then
// asks the desktop app's add-on server for every file of the editor interface from that folder.
// Run inside an Amble checkout:
//
//   node tools/package/install-check.mjs <Amble checkout> <release repository>
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const app = path.join(path.resolve(process.argv[2]), "app");
const releaseRepository = path.resolve(process.argv[3]);
const require = createRequire(path.join(app, "package.json"));
const esbuild = require("esbuild");

const work = await mkdtemp(path.join(os.tmpdir(), "amble-editor-install-"));
try {
  const checkout = path.join(work, "checkout");
  execFileSync("git", [
    "-c",
    "core.autocrlf=true",
    "clone",
    "--quiet",
    "--branch",
    "release",
    releaseRepository,
    checkout,
  ]);
  const bundled = path.join(work, "addon-web.mjs");
  await esbuild.build({
    entryPoints: [
      path.join(app, "packages/desktop/src/features/plugin-inventory/addon-web/index.ts"),
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: bundled,
  });
  const { createAddonWebServer } = await import(pathToFileURL(bundled).href);
  const server = createAddonWebServer({
    addonsDirectory: path.join(work, "none"),
    pluginFolder: async () => checkout,
    ancestors: ["paseo:"],
  });
  const { files } = JSON.parse(
    await readFile(path.join(checkout, "editor-web", "manifest.json"), "utf8"),
  );
  const names = Object.keys(files);
  for (const name of names) {
    const encoded = name.split("/").map(encodeURIComponent).join("/");
    const response = await server.respond(new URL(`paseo://addon-video-editor/${encoded}`));
    if (response.status !== 200) throw new Error(`${name} is not served (${response.status}).`);
  }
  console.log(`the desktop add-on server serves all ${names.length} listed files`);
} finally {
  await rm(work, { recursive: true, force: true });
}
