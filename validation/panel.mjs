// The panel check for the shared plugin suite (AmbleCode/amble-plugins, suite/): installs the
// candidate package into a packaged Amble desktop app in temporary homes, drives the editor with
// tools/desktop-run, and reports which editor operations were proven there.
//
// The suite gives SUITE_AMBLE (a checkout with dependencies installed), SUITE_PACKAGE (the zip) and
// SUITE_UI_RESULTS. An operation counts only when it answered and every check that used it passed.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const addon = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const amble = path.resolve(process.env.SUITE_AMBLE);
const app = path.join(amble, "app");
const results = path.resolve(process.env.SUITE_UI_RESULTS);
const work = mkdtempSync(path.join(os.tmpdir(), "video-panel-"));
const out = path.join(path.dirname(results), "desktop-run");

function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: "inherit", shell: process.platform === "win32", ...options });
}

// The zip holds one video-editor/ folder. Windows' own tar reads zips; Git's reads "C:" as a host.
const unpacked = path.join(work, "unpacked");
if (process.platform === "linux") {
  run("unzip", ["-q", path.resolve(process.env.SUITE_PACKAGE), "-d", unpacked]);
} else {
  const tar = process.platform === "win32" ? "C:\\Windows\\System32\\tar.exe" : "tar";
  execFileSync("node", ["-e", "require('node:fs').mkdirSync(process.argv[1])", unpacked]);
  execFileSync(tar, ["-xf", path.resolve(process.env.SUITE_PACKAGE), "-C", unpacked]);
}
const release = path.join(unpacked, "video-editor");
const git = (...args) => execFileSync("git", ["-C", release, ...args], { stdio: "pipe" });
git("init", "--quiet", "--initial-branch=release");
git("config", "core.autocrlf", "false");
git("config", "user.name", "plugin-suite");
git("config", "user.email", "suite@invalid.example");
git("add", "--all", "--force");
git("commit", "--quiet", "--message", "package under test");

if (!existsSync(path.join(app, "packages/desktop/release"))) {
  run("node", ["node_modules/electron/install.js"], { cwd: app });
  run(
    "npm",
    [
      "run",
      "build:desktop",
      "--",
      process.platform === "win32" ? "--win" : process.platform === "darwin" ? "--mac" : "--linux",
      "dir",
      "-c.forceCodeSigning=false",
      // Lets the run answer native dialogs; the only difference from the shipped build.
      "-c.electronFuses.enableNodeCliInspectArguments=true",
    ],
    {
      cwd: app,
      env: {
        ...process.env,
        APP_VARIANT: "production",
        NODE_ENV: "production",
        LYRE_DESKTOP_EXPORT_MAX_WORKERS: "2",
      },
    },
  );
}

const command = [
  path.join(addon, "tools/desktop-run/run.mjs"),
  "--amble",
  amble,
  "--release",
  release,
  "--out",
  out,
];
const driven =
  process.platform === "linux"
    ? spawnSync(
        "xvfb-run",
        ["-a", "--server-args=-screen 0 1920x1080x24", "node", ...command],
        { stdio: "inherit" },
      )
    : spawnSync("node", command, { stdio: "inherit" });

const { tools } = JSON.parse(readFileSync(path.join(out, "desktop.json"), "utf8"));
writeFileSync(
  results,
  JSON.stringify({
    checks: Object.entries(tools).map(([name, passed]) => ({
      id: `ui:tool/${name}`,
      status: passed ? "pass" : "fail",
    })),
  }),
);
process.exit(driven.status ?? 1);
