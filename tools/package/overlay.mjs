// Puts this repository into a checkout of AmbleCode/Amble, which supplies the plugin SDK, the
// packaging script and the desktop app's content policy:
//
//   node tools/package/overlay.mjs <Amble checkout> [--package]
//
// The checkout's app/extensions/video-editor is replaced by the files tracked here, and this
// add-on's file list is written into the packaging inventory. --package removes the source-install
// build guard, because a published archive already carries the built editor interface.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
if (!process.argv[2]) throw new Error("Pass the Amble checkout.");
const amble = path.resolve(process.argv[2]);
const forPackage = process.argv.includes("--package");
const target = path.join(amble, "app/extensions/video-editor");

// Files that belong to this repository and are not part of the add-on's folder.
const OWN = new Set([".gitignore", "CONTRIBUTING.md", "NOTICE", "SECURITY.md", "docs/FEATURES.md"]);

const tracked = execFileSync("git", ["-C", root, "ls-files", "-z"])
  .toString()
  .split("\0")
  .filter((name) => name && !name.startsWith(".github/") && !OWN.has(name));

rmSync(target, { recursive: true, force: true });
for (const name of tracked) {
  mkdirSync(path.dirname(path.join(target, name)), { recursive: true });
  copyFileSync(path.join(root, name), path.join(target, name));
}
if (forPackage) {
  const manifestFile = path.join(target, "amble-plugin.json");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  delete manifest.build;
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
}

const file = path.join(amble, "scripts/built-extension-delivery/inventory.json");
const inventory = JSON.parse(readFileSync(file, "utf8"));
const entry = JSON.parse(readFileSync(path.join(here, "inventory-entry.json"), "utf8"));
inventory.products = [...inventory.products.filter((product) => product.id !== entry.id), entry];
writeFileSync(file, `${JSON.stringify(inventory, null, 2)}\n`);
console.log(`${tracked.length} files placed in ${target}`);
