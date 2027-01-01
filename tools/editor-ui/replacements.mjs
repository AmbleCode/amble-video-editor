// The packages the editor is built with in place of the ones it pins, and the source archives the
// add-on carries for its copyleft components. Everything is pinned in replacements.json.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

async function download({ tarball, integrity }) {
  const response = await fetch(tarball);
  if (!response.ok) throw new Error(`${tarball} answered ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  if (actual !== integrity) throw new Error(`${tarball} is not the pinned file (${actual}).`);
  return bytes;
}

/**
 * Unpacks the replacement packages into <staging>/replaced/node_modules. `own` maps a package name
 * to a folder holding a person's own build of it, used instead of the pinned one.
 */
export async function stagePackages({ pins, staging, own }) {
  const replaced = path.join(staging, "replaced");
  for (const [name, pin] of Object.entries(pins.packages)) {
    const folder = path.join(replaced, "node_modules", name);
    mkdirSync(folder, { recursive: true });
    if (own[name]) {
      cpSync(own[name], folder, { recursive: true });
      continue;
    }
    const archive = `${path.basename(name)}-${pin.version}.tgz`;
    writeFileSync(path.join(replaced, archive), await download(pin));
    // Relative names: GNU tar reads "C:" in a path as another computer.
    const into = path.relative(replaced, folder).replaceAll("\\", "/");
    execFileSync("tar", ["-xzf", archive, "-C", into, "--strip-components=1"], { cwd: replaced });
  }
}

/** Writes the corresponding source of the MPL and LGPL components into <built>/source. */
export async function writeSources({ pins, built, own, upstream, commit }) {
  const folder = path.join(built, "source");
  mkdirSync(folder, { recursive: true });
  const { mediabunny, lame, ffmpeg } = pins.sources;
  writeFileSync(
    path.join(folder, `mediabunny-${mediabunny.version}.tgz`),
    await download(mediabunny),
  );
  const patch = execFileSync("git", ["-C", upstream, "show", `${commit}:${mediabunny.patch.path}`]);
  if (createHash("sha256").update(patch).digest("hex") !== mediabunny.patch.sha256) {
    throw new Error("The Mediabunny source patch does not match the reviewed OpenReel patch.");
  }
  writeFileSync(path.join(folder, path.basename(mediabunny.patch.path)), patch);
  const keep = async (name, pin) =>
    writeFileSync(path.join(folder, `${name}-${pin.version}.tgz`), await download(pin));
  // A person's own encoder has its own source; the pinned one would describe the wrong binary.
  if (!own["@mediabunny/mp3-encoder"]) {
    await keep("mediabunny-mp3-encoder", pins.packages["@mediabunny/mp3-encoder"]);
    writeFileSync(path.join(folder, `lame-${lame.version}.tar.gz`), await download(lame));
  }
  await keep("mediabunny-flac-encoder", pins.packages["@mediabunny/flac-encoder"]);
  if (own["@mediabunny/aac-encoder"]) return;
  await keep("mediabunny-aac-encoder", pins.packages["@mediabunny/aac-encoder"]);
  const checkout = mkdtempSync(path.join(os.tmpdir(), "amble-ffmpeg-source-"));
  const git = (...args) => execFileSync("git", ["-C", checkout, ...args], { stdio: "inherit" });
  try {
    git("init", "--quiet");
    git("fetch", "--quiet", "--depth", "1", ffmpeg.repository, ffmpeg.commit);
    const short = ffmpeg.commit.slice(0, 12);
    git(
      "-c",
      "core.autocrlf=false",
      "archive",
      "--format=tar.gz",
      `--prefix=ffmpeg-${short}/`,
      "-o",
      path.resolve(folder, `ffmpeg-${short}.tar.gz`),
      ffmpeg.commit,
    );
  } finally {
    rmSync(checkout, { recursive: true, force: true, maxRetries: 3 });
  }
}
