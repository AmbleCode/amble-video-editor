// Makes the commit people install: this repository's plugin files plus the built editor interface.
// `amble plugin install github:AmbleCode/amble-video-editor --ref <commit>` then needs only Git:
// nothing is built or downloaded on the person's computer.
//
//   node tools/package/git-release.mjs --interface <editor-web> --repo <folder> [--parent <commit>]
//
// --repo is a Git repository (created when missing). The commit is left on its `release` branch.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { values } = parseArgs({
  options: {
    interface: { type: "string" },
    repo: { type: "string" },
    parent: { type: "string" },
  },
});
const built = path.resolve(values.interface);
const repo = path.resolve(values.repo);
/** GitHub refuses larger files. */
const FILE_LIMIT = 100 * 1024 * 1024;

const source = (...args) => execFileSync("git", ["-C", root, ...args]).toString();
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const listed = manifest.files.filter((entry) => !entry.startsWith("!") && entry !== "editor-web");
// The same exclusions package.json lists: tests and their fixtures do not ship.
const excluded = /(\.test\.ts|\.test-support\.ts)$|^server\/fixtures\//u;
const tracked = source("ls-files", "-z")
  .split("\0")
  .filter(
    (name) =>
      name === "package.json" ||
      listed.some((entry) => name === entry || name.startsWith(`${entry}/`)),
  )
  .filter((name) => !excluded.test(name));

const tree = mkdtempSync(path.join(os.tmpdir(), "video-editor-release-"));
for (const name of tracked) {
  mkdirSync(path.dirname(path.join(tree, name)), { recursive: true });
  copyFileSync(path.join(root, name), path.join(tree, name));
}
cpSync(built, path.join(tree, "editor-web"), { recursive: true });
// Line endings must reach every computer unchanged: the interface is checked against its hashes.
writeFileSync(path.join(tree, ".gitattributes"), "* -text\n");

for (const required of [
  "amble-plugin.json",
  "LICENSE",
  "LICENSE-openreel",
  "NOTICE.md",
  "THIRD-PARTY-NOTICES.md",
  "editor-web/manifest.json",
  "editor-web/LICENSE.txt",
  "editor-web/THIRD-PARTY-NOTICES.txt",
]) {
  if (!existsSync(path.join(tree, required))) throw new Error(`The release has no ${required}.`);
}
const files = readdirSync(tree, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.join(entry.parentPath, entry.name));
let total = 0;
for (const file of files) {
  const { size } = statSync(file);
  if (size > FILE_LIMIT) throw new Error(`${file} is ${size} bytes, above GitHub's file limit.`);
  total += size;
}

if (!existsSync(path.join(repo, ".git"))) {
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "--quiet", repo]);
}
const date = source("show", "-s", "--format=%cI", "HEAD").trim();
const release = (args) =>
  execFileSync("git", ["--git-dir", path.join(repo, ".git"), "--work-tree", tree, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    },
  })
    .toString()
    .trim();
release(["-c", "core.autocrlf=false", "add", "--all", "--force"]);
const commit = release([
  "commit-tree",
  release(["write-tree"]),
  ...(values.parent ? ["-p", values.parent] : []),
  "-m",
  `build: Video editor ${manifest.version} from ${source("rev-parse", "HEAD").trim()}`,
]);
release(["update-ref", "refs/heads/release", commit]);
rmSync(tree, { recursive: true, force: true });
console.log(`release commit ${commit}: ${files.length} files, ${(total / 1048576).toFixed(1)} MB`);
