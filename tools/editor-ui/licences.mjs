// Writes the notices for everything the built editor interface actually contains: the packages
// the bundler reported, the shipped font families and the bundled artwork and models.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const LICENCE_FILE = /^(?:licen[cs]e|copying|notice)(?:[-.][\w.-]+)?$/iu;

function packageRoot(moduleId) {
  const clean = moduleId.replaceAll("\0", "").split("?")[0].replaceAll("\\", "/");
  const at = clean.lastIndexOf("/node_modules/");
  if (at < 0) return null;
  const parts = clean.slice(at + "/node_modules/".length).split("/");
  const depth = parts[0].startsWith("@") ? 2 : 1;
  return `${clean.slice(0, at)}/node_modules/${parts.slice(0, depth).join("/")}`;
}

const PERMISSIVE = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "Unlicense",
  "Zlib",
]);

/** The copyleft components the owner approved (2026-12-16 and 2026-12-30), by exact version. Nothing else is. */
export const APPROVED = {
  "@mediabunny/aac-encoder@1.66.8": "MPL-2.0",
  "@mediabunny/flac-encoder@1.66.8": "MPL-2.0",
  "@mediabunny/mp3-encoder@1.66.8": "MPL-2.0",
  "mediabunny@1.25.3": "MPL-2.0",
};

/**
 * Eigen (MPL-2.0) may be compiled, unmodified, into the ONNX Runtime and MediaPipe WebAssembly
 * (owner decision 2026-12-17, this add-on only). The approval is for these exact files: another
 * file, or other bytes under the same name, is refused.
 */
export const EIGEN_FILES = [
  {
    file: "ort/ort-wasm-simd-threaded.jsep.wasm",
    sha256: "c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39",
    eigen: "1d8b82b0740839c0de7f1242a3585e3390ff5f33",
  },
  {
    file: "vendor/mediapipe/wasm/vision_wasm_internal.wasm",
    sha256: "6a5c64584c2ab61c763b6e204afbdbc7ce1caf7f5216187322bca8df94f646bc",
    eigen: "4c38131a16803130b66266a912029504f2cf23cd",
  },
  {
    file: "vendor/ort-wasm-simd-threaded.wasm",
    sha256: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
    eigen: "1d8b82b0740839c0de7f1242a3585e3390ff5f33",
  },
];

function approvedEigen(name, bytes) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return EIGEN_FILES.some(
    (item) => item.sha256 === sha256 && (name === item.file || name.endsWith(`/${item.file}`)),
  );
}

export function permissive(expression) {
  return expression
    .replace(/[()]/gu, "")
    .split(" OR ")
    .some((choice) => choice.split(" AND ").every((part) => PERMISSIVE.has(part.trim())));
}

export function refusedPackages(listed) {
  return listed
    .filter(([name, item]) => !permissive(item.licence) && APPROVED[name] !== item.licence)
    .map(([name, item]) => `${name} (${item.licence || "licence not declared"})`);
}

// Code compiled into a shipped file, which no package's declared licence shows. `approved` says
// whether the owner approved it in that file.
const EMBEDDED = [
  {
    component: "FFmpeg (LGPL-2.1-or-later)",
    marker: /Lavc\d+\.\d+|Lavf\d+\.\d+/u,
    approved: (name) => /(?:^|\/)assets\/mediabunny-aac-encoder-[^/]*\.js$/u.test(name),
  },
  {
    component: "Eigen (MPL-2.0)",
    marker: /Eigen::|N5Eigen|Eigen:\s+YES/u,
    approved: approvedEigen,
  },
  // Approved only in its own file, so that it can be replaced (owner decision 2026-12-30).
  {
    component: "LAME (LGPL-2.0-or-later)",
    marker: /LAME3\.\d+|Failed to initialize the MP3 encoder/u,
    approved: (name) => /(?:^|\/)assets\/mediabunny-mp3-encoder-[^/]*\.js$/u.test(name),
  },
  { component: "x264 (GPL-2.0-or-later)", marker: /x264 - core/u },
];

/** Looks inside every script and WebAssembly file under the given folders. */
export function refusedFiles(folders) {
  const refused = [];
  for (const folder of folders) {
    if (!existsSync(folder)) continue;
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      const name = `${path.basename(folder)}/${path.relative(folder, file).replaceAll("\\", "/")}`;
      if (/ffmpeg-core[^/]*\.(?:js|wasm)$/u.test(name)) {
        refused.push(`FFmpeg core (GPL-2.0-or-later) as ${name}`);
      }
      if (!/\.(?:js|mjs|wasm)$/u.test(name)) continue;
      const bytes = readFileSync(file);
      const content = bytes.toString("latin1");
      for (const { component, marker, approved } of EMBEDDED) {
        if (marker.test(content) && !approved?.(name, bytes))
          refused.push(`${component} in ${name}`);
      }
    }
  }
  return refused.sort();
}

// Licences whose full text the notices carry once, for packages that ship no licence file.
const STANDARD = /^(?:MIT|Apache-2\.0)$/u;

function attribution(manifest, licence) {
  const author =
    typeof manifest.author === "string" ? manifest.author : (manifest.author?.name ?? "");
  const source =
    typeof manifest.repository === "string"
      ? manifest.repository
      : (manifest.repository?.url ?? "");
  return [
    "The package ships no licence file.",
    author && `Author declared by the package: ${author}.`,
    source && `Source: ${source}`,
    STANDARD.test(licence) && `The ${licence} text is reproduced below.`,
  ]
    .filter(Boolean)
    .join("\n");
}

const MIT_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

function packages(moduleIds) {
  const found = new Map();
  for (const id of moduleIds) {
    const root = packageRoot(id);
    if (!root || !existsSync(path.join(root, "package.json"))) continue;
    const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    const texts = readdirSync(root)
      .filter((name) => LICENCE_FILE.test(name))
      .sort()
      .map((name) => readFileSync(path.join(root, name), "utf8").trim());
    // Old packages declare `licenses: [{ type }]` instead of `license`.
    const licence =
      typeof manifest.license === "string"
        ? manifest.license
        : (manifest.license?.type ??
          manifest.licenses?.map((entry) => entry.type).join(" OR ") ??
          "");
    const unfiled = !texts.length;
    if (unfiled) texts.push(attribution(manifest, licence));
    found.set(`${manifest.name}@${manifest.version}`, {
      licence,
      texts,
      bare: !licence || (unfiled && !STANDARD.test(licence)),
    });
  }
  return [...found].sort(([a], [b]) => a.localeCompare(b));
}

/**
 * Writes the notices and returns what may not ship (`refused`) and the packages that carry no
 * licence file or name (`attention`). `vendored` are further folders the add-on ships.
 */
export function writeNotices({
  out,
  moduleIds,
  here,
  checkout,
  apache,
  models,
  encoder,
  lame,
  libflac,
  vendored,
}) {
  const listed = packages(moduleIds);
  const fonts = JSON.parse(readFileSync(path.join(here, "licences/fonts.json"), "utf8"));
  const ofl = readFileSync(path.join(checkout, "apps/web/public/fonts/fraunces-OFL.txt"), "utf8");
  const sections = [
    "Third-party notices for the video editor interface.",
    "## Software packages",
    ...listed.map(
      ([name, item]) =>
        `### ${name} (${item.licence || "licence not declared"})\n\n${item.texts.join("\n\n")}`,
    ),
    "## Copyleft components",
    readFileSync(path.join(here, "licences/copyleft.txt"), "utf8").trim(),
    "## GNU Lesser General Public License 2.1 (FFmpeg)",
    readFileSync(path.join(encoder, "licenses/ffmpeg/LICENSE.md"), "utf8").trim(),
    readFileSync(path.join(encoder, "licenses/ffmpeg/COPYING.LGPLv2.1"), "utf8").trim(),
    "## GNU Library General Public License 2 (LAME)",
    readFileSync(path.join(lame, "LICENSE"), "utf8").trim(),
    readFileSync(path.join(lame, "COPYING"), "utf8").trim(),
    "## libFLAC (BSD-3-Clause)",
    readFileSync(path.join(libflac, "COPYING.Xiph"), "utf8").trim(),
    "## Mozilla Public License 2.0 (Eigen)",
    readFileSync(path.join(here, "../../vendor/LICENSE-eigen-MPL-2.0.txt"), "utf8").trim(),
    "## MIT License",
    MIT_TEXT,
    "## Models, runtimes and typefaces",
    ...models,
    "## Fonts",
    ...fonts.map((font) => [font.family, font.licence, font.copyright].filter(Boolean).join(" | ")),
    "## SIL Open Font License 1.1",
    ofl.slice(ofl.indexOf("SIL OPEN FONT LICENSE Version 1.1") - 60).trim(),
    "## Apache License 2.0",
    readFileSync(apache, "utf8").trim(),
    "## Ubuntu Font Licence 1.0",
    readFileSync(path.join(here, "licences/Ubuntu-Font-Licence-1.0.txt"), "utf8").trim(),
    "## Emoji artwork",
    readFileSync(path.join(checkout, "apps/web/public/emoji/LICENSE.txt"), "utf8").trim(),
  ];
  writeFileSync(path.join(out, "THIRD-PARTY-NOTICES.txt"), `${sections.join("\n\n")}\n`);
  return {
    count: listed.length,
    attention: listed
      .filter(([, item]) => item.bare)
      .map(([name, item]) => `${name} (${item.licence || "?"})`),
    refused: [...refusedPackages(listed), ...refusedFiles([out, ...vendored])],
  };
}
