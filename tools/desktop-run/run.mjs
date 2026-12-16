// Drives a packaged Amble desktop app with the plugin installed from its release commit: opens the editor's tab,
// answers the recording dialogs, records, saves, downloads, copies, and runs the editing proofs.
//
//   node tools/desktop-run/run.mjs --amble <built checkout> --release <release repository> --out <folder>
//
// The app must be built with `-c.electronFuses.enableNodeCliInspectArguments=true`, which is the
// only difference from the shipped build: it lets this script answer native dialogs and choose
// where downloads land. Everything runs in temporary homes, away from any installed Amble.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { launchApp } from "./app.mjs";
import { proveFeatures } from "../editor-ui/smoke/features.mjs";

const { values } = parseArgs({
  options: { amble: { type: "string" }, release: { type: "string" }, out: { type: "string" } },
});
const app = path.join(path.resolve(values.amble), "app");
const releaseRepository = path.resolve(values.release);
const out = path.resolve(values.out);
mkdirSync(out, { recursive: true });
const require = createRequire(path.join(app, "package.json"));

const builds = path.join(app, "packages/desktop/release");
function packaged() {
  if (process.platform === "darwin") {
    const folder = readdirSync(builds).find((name) => /^mac/u.test(name));
    // The bundle keeps the name of the install it updates.
    const output = path.join(builds, folder);
    const appName = readdirSync(output).find((name) => name.endsWith(".app"));
    const bundle = path.join(output, appName, "Contents");
    return {
      executable: path.join(bundle, "MacOS", "Lyre Foundation"),
      shim: path.join(bundle, "Resources", "bin", "paseo"),
    };
  }
  const windows = process.platform === "win32";
  const root = path.join(builds, windows ? "win-unpacked" : "linux-unpacked");
  return {
    executable: path.join(root, windows ? "Amble.exe" : "lyre"),
    shim: path.join(root, "resources", "bin", windows ? "paseo.cmd" : "paseo"),
  };
}
const { executable, shim } = packaged();

const home = await mkdtemp(path.join(os.tmpdir(), "amble-editor-home-"));
const userData = await mkdtemp(path.join(os.tmpdir(), "amble-editor-profile-"));
const freePort = () =>
  new Promise((done) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port: free } = server.address();
      server.close(() => done(free));
    });
  });
const port = await freePort();
const debugPort = await freePort();
const listen = `127.0.0.1:${port}`;
await writeFile(
  path.join(home, "config.json"),
  JSON.stringify({
    version: 1,
    daemon: { listen, relay: { enabled: false }, mcp: { enabled: false, injectIntoAgents: false } },
  }),
);
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(PASEO|LYRE|AMBLE)_/u.test(key)),
  ),
  HOME: home,
  USERPROFILE: home,
  AMBLE_HOME: home,
  PASEO_HOME: home,
  PASEO_LISTEN: listen,
  PASEO_ELECTRON_USER_DATA_DIR: userData,
  // A made-up camera and microphone: runners have none.
  PASEO_ELECTRON_FLAGS: `${process.platform === "darwin" ? "--force-device-scale-factor=0.6 " : ""}${process.platform === "linux" ? "--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist " : ""}--use-fake-device-for-media-stream --remote-debugging-address=127.0.0.1 --remote-debugging-port=${debugPort}`,
};

const results = [];
function report(name, passed, detail = "") {
  results.push({ name, passed, detail });
  console.log(`${passed ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

function cli(...args) {
  const answer =
    process.platform === "win32"
      ? spawnSync(
          "cmd.exe",
          ["/d", "/s", "/c", `""${shim}" ${args.map((arg) => `"${arg}"`).join(" ")}"`],
          { env, encoding: "utf8", timeout: 180_000, windowsVerbatimArguments: true },
        )
      : spawnSync(shim, args, { env, encoding: "utf8", timeout: 180_000 });
  if (answer.status !== 0) {
    throw new Error(`amble ${args.join(" ")}: ${answer.stderr || answer.stdout || answer.error}`);
  }
  return answer.stdout.trim();
}

/** Every file under a folder, for looking at what reached the computer's storage. */
function filesUnder(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return entry.isFile() ? [{ file: full, bytes: statSync(full).size }] : [];
  });
}

const electron = await launchApp({
  executable,
  env,
  log: path.join(out, "app.log"),
  require,
  debugPort,
});

let page;
const consoleErrors = [];
try {
  const downloadsFolder = path.join(out, "downloads");
  mkdirSync(downloadsFolder, { recursive: true });
  // Native dialogs cannot be clicked from outside, so they are recorded and answered here. An
  // unanswered one takes its cancel button, as Escape would.
  await electron.evaluate(({ app, dialog, session }, folder) => {
    globalThis.asked = [];
    globalThis.answers = [];
    globalThis.saved = [];
    const fs = require("node:fs");
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1);
      const response = globalThis.answers.shift() ?? options.cancelId ?? 0;
      globalThis.asked.push({ ...options, response });
      return { response, checkboxChecked: false };
    };
    let count = 0;
    session.defaultSession.on("will-download", (_event, item) => {
      const file = `${folder}/${++count}-${item.getFilename()}`;
      item.setSavePath(file);
      item.once("done", (_done, state) =>
        globalThis.saved.push({
          file: item.getSavePath() || file,
          state,
          bytes: item.getReceivedBytes(),
          exists: fs.existsSync(item.getSavePath() || file),
          found: (() => {
            // Where a file of about this size appeared in the last few minutes.
            const hits = [];
            const look = (dir, depth) => {
              if (depth > 3 || hits.length > 6) return;
              let entries = [];
              try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
              } catch {
                return;
              }
              for (const entry of entries) {
                const full = dir + "/" + entry.name;
                if (entry.isDirectory()) look(full, depth + 1);
                else if (entry.isFile()) {
                  const info = fs.statSync(full);
                  if (Date.now() - info.mtimeMs < 300_000 && info.size > 500_000) hits.push(full + " " + info.size);
                }
              }
            };
            for (const dir of [app.getPath("downloads"), app.getPath("temp"), app.getPath("userData")]) look(dir, 0);
            return hits;
          })(),
        }),
      );
    });
  }, downloadsFolder);

  const end = Date.now() + 180_000;
  while (!page) {
    page = electron.windows().find((window) => window.url().startsWith("paseo://app/"));
    if (!page) {
      if (Date.now() > end) throw new Error("the app window did not load");
      await new Promise((done) => setTimeout(done, 500));
    }
  }
  page.on("console", (message) => {
    const text = message.text();
    if ((message.type() === "error" && !text.startsWith("INFO:")) || text.includes("Content Security Policy")) {
      consoleErrors.push(text.slice(0, 300));
    }
  });
  const resize = (width, height) =>
    electron.evaluate(
      ({ BrowserWindow }, size) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setSize(size[0], size[1]);
      },
      [width, height],
    );
  await resize(1600, 950);
  await page.waitForFunction(() => document.querySelector("#root")?.childElementCount > 0);
  for (;;) {
    const status = await page
      .evaluate(() => window.paseoDesktop.invoke("desktop_daemon_status"))
      .catch(() => null);
    if (status?.status === "running" && status.listen === listen) break;
    if (Date.now() > end) throw new Error(`no daemon: ${JSON.stringify(status)}`);
    await page.waitForTimeout(1000);
  }
  report("the packaged app starts its own computer service in a temporary home", true);

  // What a person runs, against a local copy of the repository that holds the release commit.
  const commit = execFileSync("git", ["-C", releaseRepository, "rev-parse", "release"])
    .toString()
    .trim();
  const started = Date.now();
  console.log(cli("plugin", "install", pathToFileURL(releaseRepository).href, "--ref", commit));
  const seconds = (Date.now() - started) / 1000;
  console.log(cli("plugin", "ls"));
  const installed = JSON.parse(await readFile(path.join(home, "config.json"), "utf8")).plugins[
    "video-editor"
  ].path;
  const megabytes = (folder) =>
    filesUnder(folder).reduce((sum, file) => sum + file.bytes, 0) / 1048576;
  report(
    "amble plugin install from the release commit",
    existsSync(path.join(installed, "editor-web", "manifest.json")),
    `${seconds.toFixed(0)} s, ${megabytes(installed).toFixed(0)} MB checked out, ${megabytes(path.join(home, "plugins")).toFixed(0)} MB with Git's copy`,
  );

  const project = path.join(home, "project");
  mkdirSync(project);
  await writeFile(path.join(project, "README.md"), "Video editor desktop run\n");
  const workspace = JSON.parse(
    cli(
      "workspace",
      "create",
      "--isolation",
      "local",
      "--path",
      project,
      "--title",
      "Editor run",
      "--json",
    ),
  );
  await page.evaluate(() =>
    localStorage.setItem("@paseo:onboarding", JSON.stringify({ completedAt: "1970-01-01" })),
  );

  const frame = () =>
    page.frames().find((item) => item.url().startsWith("paseo://addon-video-editor"));
  let calls = 0;
  async function run(tool, args = {}, patience = 600_000) {
    const id = `desktop-${++calls}`;
    const answer = await page.evaluate(
      ({ id, call, patience }) =>
        new Promise((done) => {
          const target = document.querySelector('iframe[title="Video editor"]');
          const finish = (value) => {
            clearTimeout(timer);
            removeEventListener("message", listen);
            done(value);
          };
          const timer = setTimeout(() => finish({ ok: false, error: "no answer" }), patience);
          function listen(event) {
            if (event.source !== target.contentWindow) return;
            if (event.data?.type !== "answer" || event.data.id !== id) return;
            finish({ ok: event.data.ok, result: event.data.result, error: event.data.error });
          }
          addEventListener("message", listen);
          target.contentWindow.postMessage(
            { channel: "amble-video-editor", type: "call", id, call },
            "*",
          );
        }),
      { id, call: { kind: "run", tool, args }, patience },
    );
    const result = typeof answer.result === "string" ? JSON.parse(answer.result) : answer.result;
    return { ok: answer.ok && result?.ok !== false, result: result ?? answer.error };
  }

  async function ready() {
    const until = Date.now() + 180_000;
    await page.locator('iframe[title="Video editor"]').first().waitFor({ timeout: 180_000 });
    for (;;) {
      if (frame() && (await run("get_editor_state", {}, 5000)).ok) break;
      if (Date.now() > until) throw new Error("the editor did not become ready");
      await page.waitForTimeout(1000);
    }
    await page.waitForTimeout(2000);
  }

  async function openTab() {
    await page.getByRole("button", { name: "Editor run", exact: true }).first().click();
    await page.waitForURL((url) => url.pathname.endsWith(`/workspace/${workspace.workspaceId}`));
    await page
      .locator('iframe[title="Video editor"]')
      .first()
      .waitFor({ timeout: 15_000 })
      .catch(() => undefined);
    if (!(await page.locator('iframe[title="Video editor"]').count())) {
      await page.getByTestId("workspace-new-tab-button").first().click();
      await page.getByText("Video editor", { exact: true }).last().click();
    }
    await ready();
  }

  await page.reload();
  // A plugin installed from the command line waits for a person to allow its interface in this app.
  const allow = page.getByRole("button", { name: "Allow", exact: true });
  await allow.click({ timeout: 120_000 });
  await allow.waitFor({ state: "hidden" });
  report("the app asks before it runs the installed plugin", true);
  await openTab();
  await page.screenshot({ path: path.join(out, "tab.png") });
  report("the editor opens in a workspace tab, framed from its own origin", true, frame().url());

  const reloadEditor = async () => {
    await frame()
      .evaluate(() => location.reload())
      .catch(() => undefined);
    await page.waitForTimeout(3000);
    await ready();
  };
  const answer = (...list) =>
    electron.evaluate((_electronModules, next) => {
      globalThis.answers = next;
      globalThis.asked = [];
    }, list);
  const asked = () => electron.evaluate(() => globalThis.asked);
  const capture = (constraints) =>
    frame().evaluate(async (wanted) => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(wanted);
        const kinds = stream.getTracks().map((track) => track.kind);
        for (const track of stream.getTracks()) track.stop();
        return { kinds };
      } catch (error) {
        return { error: error.name };
      }
    }, constraints);
  async function check(label, proof) {
    try {
      report(label, true, (await proof()) ?? "");
    } catch (error) {
      report(label, false, String(error.message ?? error).slice(0, 4000));
      await page.screenshot({ path: path.join(out, `fail-${label.replace(/\W+/gu, "-")}.png`) });
      await page.keyboard.press("Escape");
    }
  }
  const expect = (passed, value) => {
    if (!passed) throw new Error(JSON.stringify(value).slice(0, 4000));
  };

  const systemStatus = await electron.evaluate(({ systemPreferences }) =>
    typeof systemPreferences.getMediaAccessStatus === "function"
      ? Object.fromEntries(
          ["camera", "microphone", "screen"].map((kind) => [
            kind,
            systemPreferences.getMediaAccessStatus(kind),
          ]),
        )
      : null,
  );
  console.log(`operating system media access on this runner: ${JSON.stringify(systemStatus)}`);
  // Runners cannot answer the system's own prompt, so its answer is set here.
  const system = (status) =>
    electron.evaluate(({ systemPreferences }, value) => {
      systemPreferences.getMediaAccessStatus = () => value;
      systemPreferences.askForMediaAccess = async () => value === "granted";
    }, status);
  await system("granted");

  await check("recording: refusing the dialog refuses the microphone", async () => {
    await answer(0);
    const got = await capture({ audio: true });
    const dialogs = await asked();
    expect(got.error === "NotAllowedError", got);
    expect(dialogs.length === 1 && dialogs[0].defaultId === 0 && dialogs[0].cancelId === 0, dialogs);
    expect(dialogs[0].buttons[0] === "Don't allow", dialogs);
  });
  await check("recording: allowing gives the camera and microphone", async () => {
    await reloadEditor();
    await answer(1);
    const got = await capture({ audio: true, video: true });
    expect(got.kinds?.includes("audio") && got.kinds.includes("video"), {
      got,
      asked: await asked(),
    });
  });
  if (process.platform !== "linux") {
    await check("recording: a system refusal is explained", async () => {
      await reloadEditor();
      await system("denied");
      await answer(1, 0);
      const got = await capture({ audio: true });
      const dialogs = await asked();
      await system("granted");
      expect(got.error && JSON.stringify(dialogs).includes("ADDON_CAPTURE_OS_DENIED"), {
        got,
        dialogs,
      });
    });
  }
  await check("recording: refusing the screen records nothing", async () => {
    await reloadEditor();
    await answer(0);
    const logged = (await readFile(path.join(out, "app.log"), "utf8")).length;
    // Chromium wants a click behind a screen request, so the request is made from a real one.
    await frame().evaluate(() => {
      window.__screen = new Promise((done) => {
        document.addEventListener(
          "click",
          () =>
            navigator.mediaDevices.getDisplayMedia({ video: true }).then(
              () => done({ allowed: true }),
              (error) =>
                done({
                  error: error.name,
                  message: error.message,
                  active: navigator.userActivation?.isActive,
                  policy: document.featurePolicy?.allowsFeature("display-capture"),
                  api: typeof navigator.mediaDevices.getDisplayMedia,
                }),
            ),
          { once: true },
        );
      });
    });
    await frame().locator("body").click({ position: { x: 5, y: 5 } });
    const got = await frame().evaluate(() => window.__screen);
    // The same request from the app's own page tells whether the handler is reached at all.
    await page.evaluate(() => {
      window.__top = new Promise((done) => {
        document.addEventListener(
          "click",
          () =>
            navigator.mediaDevices.getDisplayMedia({ video: true }).then(
              () => done("allowed"),
              (error) => done(error.message),
            ),
          { once: true },
        );
      });
    });
    await page.mouse.click(200, 500);
    const fromApp = await page.evaluate(() =>
      Promise.race([
        window.__top,
        new Promise((done) => setTimeout(() => done("no answer in 10 s"), 10_000)),
      ]),
    );
    expect(!got.allowed && (await asked()).length === 1, {
      got,
      fromApp,
      asked: await asked(),
      log: (await readFile(path.join(out, "app.log"), "utf8")).slice(logged).slice(-600),
    });
  });
  await check("recording: the editor records a chosen screen into the project", async () => {
    const media = async () => {
      const data = (await run("list_media")).result?.data;
      return Array.isArray(data) ? data : (data?.media ?? data?.items ?? []);
    };
    const before = (await media()).length;
    await answer(1, 1);
    await reloadEditor();
    await frame().getByRole("button", { name: "Media", exact: true }).first().click();
    await frame().getByRole("button", { name: "Record", exact: true }).first().click();
    await frame().getByRole("menuitem", { name: /Record screen or camera/u }).first().click();
    await frame().getByRole("button", { name: "Start Recording" }).click();
    await page.waitForTimeout(9000);
    await page.screenshot({ path: path.join(out, "recording.png") });
    await frame().getByRole("button", { name: /Stop/u }).first().click();
    const until = Date.now() + 60_000;
    while ((await media()).length === before) {
      expect(Date.now() < until, { asked: await asked() });
      await page.waitForTimeout(1000);
    }
    const dialogs = await asked();
    expect(dialogs.length === 2 && dialogs[0].buttons.includes("Choose a screen"), dialogs);
    await page.keyboard.press("Escape");
  });

  await check("clipboard: the editor can copy to this computer", async () => {
    await frame().locator("body").click({ position: { x: 5, y: 5 } });
    await frame().evaluate(() => navigator.clipboard.writeText("amble-clipboard-proof"));
    const text = await electron.evaluate(({ clipboard }) => clipboard.readText());
    expect(text === "amble-clipboard-proof", text);
  });

  // The test's own connection to the window saves what the editor downloads, so that is read.
  const downloads = [];
  page.on("download", (item) => downloads.push(item));
  let taken = 0;
  const takeDownload = async (timeout) => {
    const until = Date.now() + timeout;
    while (downloads.length <= taken) {
      if (Date.now() > until) throw new Error("nothing was downloaded");
      await page.waitForTimeout(500);
    }
    const item = downloads[taken++];
    const failure = await item.failure();
    if (failure) throw new Error(`download failed: ${failure}`);
    return await item.path();
  };
  await reloadEditor();
  await run("create_text_clip", {
    clip: { text: "Hello from the agent", startTime: 0, duration: 3 },
  });
  // The workspace's computer is this one, so a render is read where the editor says it is.
  const readExport = async (file) => file;
  await proveFeatures({ page, frame, run, takeDownload, readExport, folder: out, report });

  await check("save: the large media reaches the computer's storage", async () => {
    const large = () =>
      filesUnder(home).filter(
        (item) => item.bytes >= 200_000_000 && !item.file.startsWith(path.join(home, "project")),
      );
    const until = Date.now() + 180_000;
    while (!large().length) {
      expect(Date.now() < until, "no file of 200 MB was saved");
      await page.waitForTimeout(2000);
    }
    return path.relative(home, large()[0].file);
  });
  await check("save: the project is there after the app reloads", async () => {
    const count = async () => (await run("get_editor_state")).result?.data?.clipCount;
    // The editor says when everything is stored; a large file takes a while.
    await frame()
      .getByText(/^Saved/u)
      .first()
      .waitFor({ timeout: 120_000 })
      .catch(() => undefined);
    await page.waitForTimeout(8000);
    const state = async () => {
      const data = (await run("get_editor_state")).result?.data ?? {};
      return { clips: data.clipCount, name: data.projectName ?? data.name, id: data.projectId };
    };
    const stored = () =>
      filesUnder(home)
        .filter((item) => /video|editor|project/iu.test(item.file) && item.bytes < 100_000_000)
        .map((item) => `${path.relative(home, item.file)} ${item.bytes}`)
        .slice(-12);
    const before = await count();
    const wasThen = await state();
    const filesThen = stored();
    await page.reload();
    await openTab();
    await page.waitForTimeout(5000);
    const after = await count();
    expect(before > 0 && after === before, {
      before,
      after,
      wasThen,
      now: await state(),
      filesThen,
      tabs: await page.locator('iframe[title="Video editor"]').count(),
    });
    return `${after} clips`;
  });
  // Last, because it replaces the app's own handlers: what does Electron tell the main process?
  await check("diagnostic: what a screen and a camera request look like to the main process", async () => {
    await reloadEditor();
    await electron.evaluate(({ session }) => {
      globalThis.probe = [];
      const target = session.defaultSession;
      const note = (kind, permission, details) =>
        globalThis.probe.push(
          kind + " " + permission + " " + JSON.stringify(details, (_key, value) => (typeof value === "object" && value && "processId" in value ? "frame" : value)).slice(0, 300),
        );
      target.setPermissionCheckHandler((_contents, permission, origin, details) => {
        note("check", permission, { origin, ...details });
        return true;
      });
      target.setPermissionRequestHandler((_contents, permission, callback, details) => {
        note("request", permission, details);
        callback(true);
      });
      target.setDisplayMediaRequestHandler((request, callback) => {
        globalThis.probe.push("display gesture=" + request.userGesture + " video=" + request.videoRequested + " audio=" + request.audioRequested + " " + request.frame?.url);
        callback({});
      });
    });
    const seen = {};
    for (const [name, call] of [
      ["screen", "screen"],
      ["camera", "camera"],
      ["camera and microphone", "both"],
    ]) {
      await electron.evaluate(() => {
        globalThis.probe.length = 0;
      });
      await frame().evaluate((code) => {
        window.__probe = new Promise((done) => {
          document.addEventListener(
            "click",
            () =>
              ({
                screen: () => navigator.mediaDevices.getDisplayMedia({ video: true }),
                camera: () => navigator.mediaDevices.getUserMedia({ video: true }),
                both: () => navigator.mediaDevices.getUserMedia({ video: true, audio: true }),
              })
                [code]()
                .then(
                (stream) => {
                  stream.getTracks().forEach((track) => track.stop());
                  done("allowed");
                },
                (error) => done(error.name + ": " + error.message),
              ),
            { once: true },
          );
        });
      }, call);
      await frame().locator("body").click({ position: { x: 5, y: 5 } });
      const answer = await frame().evaluate(() =>
        Promise.race([window.__probe, new Promise((done) => setTimeout(() => done("no answer"), 10_000))]),
      );
      seen[name] = { answer, calls: await electron.evaluate(() => globalThis.probe.slice()) };
    }
    throw new Error(JSON.stringify(seen));
  });
  await check("narrow window: nothing in the editor is cut off", async () => {
    await resize(1100, 800);
    await page.waitForTimeout(2000);
    const cut = await frame().evaluate(() =>
      [...document.querySelectorAll(".editor-workspace > *")]
        .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
        .map((element) => element.className.toString().slice(0, 60)),
    );
    await page.screenshot({ path: path.join(out, "narrow.png") });
    expect(cut.length === 0, cut);
    return `the editor frame is ${await frame().evaluate(() => innerWidth)} px wide`;
  });
  await page.screenshot({ path: path.join(out, "end.png") });
} catch (error) {
  report("desktop run", false, String(error.stack ?? error).slice(0, 2000));
  await page?.screenshot({ path: path.join(out, "failure.png") }).catch(() => undefined);
} finally {
  await writeFile(
    path.join(out, "desktop.json"),
    JSON.stringify({ platform: process.platform, results, consoleErrors }, null, 1),
  );
  try {
    cli("daemon", "stop", "--force");
  } catch (error) {
    console.log(String(error.message));
  }
  await electron.close().catch(() => undefined);
  for (const file of filesUnder(home).filter((item) => /daemon\.log$/u.test(item.file))) {
    await writeFile(path.join(out, "daemon.log"), await readFile(file.file));
  }
  await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  await rm(userData, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
}
const failed = results.filter((item) => !item.passed);
console.log(`${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
