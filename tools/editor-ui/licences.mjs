// Writes the notices for everything the built editor interface actually contains: the packages
// the bundler reported, the shipped font families and the bundled artwork and models.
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

/** Returns the packages that carry no licence file or name, or a licence that needs a decision. */
export function writeNotices({ out, moduleIds, here, checkout, apache, models }) {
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
      .filter(([, item]) => item.bare || /GPL|SSPL|BUSL/u.test(item.licence))
      .map(([name, item]) => `${name} (${item.licence || "?"})`),
  };
}
