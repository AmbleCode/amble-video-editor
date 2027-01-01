// Builds the editor interface the add-on ships in editor-web/, from a pinned checkout of the editor.
//
//   node tools/editor-ui/build.mjs --upstream <checkout with dependencies installed> [--out <dir>]
//     [--aac-encoder <your own build of @mediabunny/aac-encoder>]
//     [--mp3-encoder <your own build of @mediabunny/mp3-encoder>]
//
// The checkout is used as scratch space (a folder is added under apps/web); its source is not edited.
// Install its dependencies with scripts off: pnpm install --frozen-lockfile --ignore-scripts
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXCLUDED_FILES, EXCLUDED_FONTS } from "./changes.mjs";
import { writeNotices } from "./licences.mjs";
import { stagePackages, writeSources } from "./replacements.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const option = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? path.resolve(process.argv[at + 1]) : null;
};
const upstream = option("--upstream");
const out = option("--out") ?? path.join(root, "editor-web");
if (!upstream) throw new Error("Pass --upstream <editor checkout>.");

const pin = JSON.parse(readFileSync(path.join(here, "upstream.json"), "utf8"));
const head = execFileSync("git", ["-C", upstream, "rev-parse", "HEAD"]).toString().trim();
if (head !== pin.commit) throw new Error(`The checkout is at ${head}; the pin is ${pin.commit}.`);
if (execFileSync("git", ["-C", upstream, "diff", "--stat", "HEAD"]).toString().trim()) {
  throw new Error("The checkout has local changes; build from a clean one.");
}

const pins = JSON.parse(readFileSync(path.join(here, "replacements.json"), "utf8"));
const own = Object.fromEntries(
  [
    ["@mediabunny/aac-encoder", option("--aac-encoder")],
    ["@mediabunny/mp3-encoder", option("--mp3-encoder")],
  ].filter(([, folder]) => folder),
);

const app = path.join(upstream, "apps/web");
const staging = path.join(app, "amble");
rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });
cpSync(path.join(root, "editor-ui-src"), path.join(staging, "src"), { recursive: true });
cpSync(path.join(root, "shared/editor-bridge.ts"), path.join(staging, "src/editor-bridge.ts"));
cpSync(path.join(here, "changes.mjs"), path.join(staging, "changes.mjs"));
for (const name of ["vite.config.mjs", "replacements.json", "mediabunny-compat.mjs"]) {
  cpSync(path.join(here, name), path.join(staging, name));
}
// Keep website demos out of the staged public tree before Vite copies static files.
const publicSource = path.join(app, "public");
const demos = path.join(publicSource, "demos");
cpSync(publicSource, path.join(staging, "public"), {
  recursive: true,
  filter: (file) => file !== demos,
});
await stagePackages({ pins, staging, own });

const vite = path.join(app, "node_modules/vite/bin/vite.js");
const built = path.join(staging, "dist");
const modules = path.join(staging, "modules.txt");
const result = spawnSync(process.execPath, [vite, "build", "--config", "amble/vite.config.mjs"], {
  cwd: app,
  stdio: "inherit",
  env: {
    ...process.env,
    AMBLE_OUT_DIR: built,
    AMBLE_MODULES: modules,
    VITE_PUBLIC_POSTHOG_KEY: "",
  },
});
if (result.status !== 0) throw new Error("The editor build failed.");

function files(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(path.join(directory, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

for (const name of files(built)) {
  const base = path.posix.basename(name);
  // Hidden files are placeholders, and the release's artifact upload would drop them.
  const hidden = name.split("/").some((part) => part.startsWith("."));
  if (hidden || EXCLUDED_FILES.includes(name) || EXCLUDED_FONTS.files.includes(base)) {
    rmSync(path.join(built, name));
  }
}

// Models, their runtime and the 3D typefaces ship inside the add-on; see models.json.
const extra = JSON.parse(readFileSync(path.join(here, "models.json"), "utf8"));
const place = (to, bytes) => {
  mkdirSync(path.dirname(path.join(built, to)), { recursive: true });
  writeFileSync(path.join(built, to), bytes);
};
for (const file of extra.files) {
  const response = await fetch(file.url);
  if (!response.ok) throw new Error(`${file.url} answered ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== file.bytes || sha256 !== file.sha256) {
    throw new Error(`${file.url} is not the pinned file (${bytes.length} bytes, ${sha256}).`);
  }
  place(file.to, bytes);
}
for (const file of extra.copied) place(file.to, readFileSync(path.join(upstream, file.from)));

// Drop the @font-face rules, and the files, of families that are not shipped.
const fontCss = path.join(built, "fonts/google-fonts.css");
const faces = readFileSync(fontCss, "utf8").split(/(?=@font-face)/u);
const excluded = (face) =>
  EXCLUDED_FONTS.families.some((family) => face.includes(`font-family: '${family}'`));
const urls = (text) => [...text.matchAll(/url\(\.\/([^)]+)\)/gu)].map((match) => match[1]);
const kept = faces.filter((face) => !excluded(face)).join("");
for (const name of urls(faces.filter(excluded).join(""))) {
  if (!urls(kept).includes(name)) rmSync(path.join(built, "fonts", name), { force: true });
}
writeFileSync(fontCss, kept);

cpSync(path.join(upstream, pin.licenceFile), path.join(built, "LICENSE.txt"));
await writeSources({ pins, built, own, upstream, commit: pin.commit });
const notices = writeNotices({
  out: built,
  moduleIds: readFileSync(modules, "utf8").split("\n").filter(Boolean),
  here,
  checkout: upstream,
  apache: path.join(root, "LICENSE"),
  models: extra.notices,
  encoder: path.join(staging, "replaced/node_modules/@mediabunny/aac-encoder"),
  lame: path.join(staging, "replaced/node_modules/@mediabunny/mp3-encoder/licenses/lame"),
  libflac: path.join(staging, "replaced/node_modules/@mediabunny/flac-encoder/licenses/libflac"),
  vendored: [path.join(root, "vendor")],
});
console.log(
  `${notices.count} bundled packages; no licence file: ${notices.attention.join("; ") || "none"}`,
);
if (notices.refused.length) {
  throw new Error(`Not approved for the add-on:\n  ${notices.refused.join("\n  ")}`);
}

rmSync(out, { recursive: true, force: true });
cpSync(built, out, { recursive: true });
const listed = {};
for (const name of files(out).sort()) {
  const bytes = readFileSync(path.join(out, name));
  listed[name] = {
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}
writeFileSync(
  path.join(out, "manifest.json"),
  `${JSON.stringify({ source: { version: pin.version, commit: pin.commit }, files: listed }, null, 1)}\n`,
);
rmSync(staging, { recursive: true, force: true });

const total = Object.values(listed).reduce((sum, file) => sum + file.bytes, 0);
const largest = Object.entries(listed)
  .sort((a, b) => b[1].bytes - a[1].bytes)
  .slice(0, 8)
  .map(([name, file]) => `${name} ${(file.bytes / 1048576).toFixed(1)} MB`);
console.log(`${Object.keys(listed).length} files, ${(total / 1048576).toFixed(1)} MB in ${out}`);
console.log(largest.join("\n"));
if (!existsSync(path.join(out, "index.html")) || !statSync(path.join(out, "index.html")).size) {
  throw new Error("The build has no index.html.");
}
