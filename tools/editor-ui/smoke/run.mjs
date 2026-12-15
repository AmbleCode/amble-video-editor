// Runs the built editor (editor-web/) headlessly under the desktop app's own content policy, with a
// stand-in panel around it: open an earlier project, edit it as an agent would, save and reopen.
// Exits non-zero when any of that fails.
//
//   node app/extensions/video-editor/tools/editor-ui/smoke/run.mjs [screenshot folder]
//
// Needs the app workspace installed and Playwright's Chromium.
import { mkdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { proveFeatures } from "./features.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const addon = path.resolve(here, "../../..");
const app = path.resolve(addon, "../..");
const require = createRequire(path.join(app, "package.json"));
const { chromium } = require("playwright");
const esbuild = require("esbuild");
const root = path.join(addon, "editor-web");
const shots = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), "amble-editor-smoke"));
mkdirSync(shots, { recursive: true });
// Beat detection has a built-in fallback for this optional file.
const OPTIONAL_FILES = new Set(["assets/build/beat.wasm"]);

const bundle = (
  await esbuild.build({
    entryPoints: [path.join(here, "entry.ts")],
    bundle: true,
    write: false,
    format: "iife",
    nodePaths: [path.join(app, "node_modules"), path.join(addon, "node_modules")],
  })
).outputFiles[0].text;

const listen = (handler) =>
  new Promise((done) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () =>
      done([server, `http://127.0.0.1:${server.address().port}`]),
    );
  });

const [parentServer, parent] = await listen((request, response) => {
  if (request.url === "/bundle.js") {
    return response.writeHead(200, { "content-type": "text/javascript" }).end(bundle);
  }
  response
    .writeHead(200, { "content-type": "text/html" })
    .end(
      '<iframe sandbox="allow-scripts allow-same-origin allow-downloads allow-modals allow-forms" style="width:1400px;height:860px;border:0"></iframe><script src="/bundle.js"></script>',
    );
});

// The policy text comes from the desktop app's source, so this run cannot drift from it.
const source = await readFile(
  path.join(app, "packages/desktop/src/features/plugin-inventory/addon-web/index.ts"),
  "utf8",
);
const declaration = source.slice(
  source.indexOf("export function addonWebContentPolicy"),
  source.indexOf("interface ManifestEntry"),
);
const compiled = (await esbuild.transform(declaration, { loader: "ts" })).code.replace(
  /^export /mu,
  "",
);
const policy = new Function(`${compiled}\nreturn addonWebContentPolicy;`)()([parent]);

const types = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".mjs": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};
const missing = new Set();
const [editorServer, editor] = await listen(async (request, response) => {
  const name =
    decodeURIComponent(new URL(request.url, "http://editor").pathname).slice(1) || "index.html";
  const file = path.resolve(root, name);
  try {
    if (!file.startsWith(root + path.sep)) throw new Error("outside");
    const data = await readFile(file);
    response
      .writeHead(200, {
        "content-type": types[path.extname(file)] ?? "application/octet-stream",
        "content-security-policy": policy,
      })
      .end(data);
  } catch {
    missing.add(name);
    response.writeHead(404).end();
  }
});

const failures = [];
const check = (passed, label) => {
  console.log(`${passed ? "ok  " : "FAIL"} ${label}`);
  if (!passed) failures.push(label);
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1420, height: 880 } });
const consoleErrors = [];
const external = [];
page.on("console", (message) => {
  const text = message.text();
  if (text.startsWith("Failed to load resource") && text.includes("404")) return;
  if ((message.type() === "error" && !text.startsWith("INFO:")) || text.includes("Content Security Policy")) {
    consoleErrors.push(text.slice(0, 300));
  }
});
page.on("pageerror", (error) => consoleErrors.push(`pageerror ${error.message.slice(0, 300)}`));
page.on("request", (request) => {
  const url = request.url();
  if (/^https?:/u.test(url) && !url.startsWith(parent) && !url.startsWith(editor)) {
    external.push(url.slice(0, 160));
  }
});

const log = () => page.evaluate(() => window.log);
async function until(label, test, timeout = 60_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await log();
    if (test(value)) return value;
    await page.waitForTimeout(250);
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(await log()).slice(0, 800)}`);
}
let count = 0;
/** One agent call; returns the panel's answer with the editor's result decoded. */
async function call(request) {
  const id = `call${++count}`;
  await page.evaluate((queued) => window.queue.push(queued), { id, ...request });
  // A software-encoded export takes minutes on a runner without a graphics card.
  const limit = /^export_(video|audio)$/u.test(request.tool ?? "") ? 600_000 : 60_000;
  const answer = (await until(id, (value) => value.answers[id], limit)).answers[id];
  const result = typeof answer.result === "string" ? JSON.parse(answer.result) : answer.result;
  return { ok: answer.ok && result?.ok !== false, result };
}
const run = (tool, args = {}) => call({ kind: "run", tool, args });
const openEditor = async () => {
  await page.evaluate((origin) => window.start(origin), editor);
  await until("the editor to be ready", (value) => value.statuses.includes("ready"));
  await page.waitForTimeout(2500);
};
const frameText = () => page.frames()[1].evaluate(() => document.body.innerText);

try {
  await page.goto(parent);
  await openEditor();
  check((await log()).saves === 0, "opening an earlier project saves nothing");
  check((await log()).notes.length === 0, "the earlier project is brought over without notes");
  await page.screenshot({ path: path.join(shots, "opened.png") });

  const listed = await call({ kind: "list", query: "" });
  check(listed.result?.total > 100, `the editor lists its operations (${listed.result?.total})`);
  const state = await run("get_editor_state");
  check(state.result?.data?.clipCount === 1, "the earlier clip is on the timeline");
  const title = await run("create_text_clip", {
    clip: { text: "Hello from the agent", startTime: 0, duration: 3 },
  });
  check(title.ok, "an agent adds a title");
  const marker = await run("add_marker", { time: 1, label: "cut here", color: "#ff0000" });
  check(marker.ok, "an agent adds a marker");
  check((await run("undo")).ok, "undo");
  check(!(await log()).project.includes("cut here"), "the undone marker is not in the saved copy");
  check((await run("redo")).ok, "redo");
  check(!(await run("no_such_tool")).ok, "an unknown operation is refused");
  await page.waitForTimeout(2000);
  const edited = await log();
  check(edited.saves > 0 && !edited.statuses.includes("failed"), "edits are saved");
  check(edited.errors.length === 0, `no bridge errors ${edited.errors.join("; ")}`);
  await page.screenshot({ path: path.join(shots, "edited.png") });

  await page.reload();
  await openEditor();
  const reopened = await run("get_editor_state");
  check(reopened.result?.data?.clipCount === 1, "the clip is there after reopening");
  check(reopened.result?.data?.overlayCount === 1, "the title is there after reopening");
  const project = (await log()).project;
  check(project.includes("Hello from the agent"), "the saved project holds the title");
  check(project.includes("cut here"), "the saved project holds the marker");
  check(!/Recover Your Work/u.test(await frameText()), "no local recovery copy is offered");
  await page.screenshot({ path: path.join(shots, "reopened.png") });

  // No chat panel, provider or API-key set-up is offered anywhere a person would look.
  const frame = page.frames()[1];
  const offered = new Set();
  const scan = async (where) => {
    await page.waitForTimeout(600);
    const texts = await frame.evaluate(() =>
      [
        ...document.querySelectorAll(
          "button,[role=menuitem],[role=tab],[role=option],h2,h3,h4,label,p,[aria-label]",
        ),
      ].flatMap((element) => [element.getAttribute("aria-label"), element.textContent?.trim()]),
    );
    for (const text of texts) {
      if (
        text &&
        /AI Editor|AI assist|AI Connections|AI Generate|API keys?\b|ElevenLabs|Text to speech|^AI$/iu.test(
          text,
        )
      ) {
        offered.add(`${where}: ${text.slice(0, 80)}`);
      }
    }
  };
  await scan("start");
  const menuButton = (name) =>
    frame
      .getByRole("menuitem", { name, exact: true })
      .or(frame.getByRole("button", { name, exact: true }))
      .first();
  const settingsItem = () => frame.getByRole("menuitem", { name: /^Settings…/u });
  let settingsMenu = null;
  for (const menu of ["File", "Edit", "Clip", "Sequence", "Effects", "View", "Window", "Help"]) {
    await menuButton(menu).click();
    await scan(`${menu} menu`);
    if (await settingsItem().count()) settingsMenu = menu;
    await page.keyboard.press("Escape");
  }
  check(settingsMenu !== null, "the menus offer the editor's settings");
  await menuButton(settingsMenu).click();
  await settingsItem().click();
  await frame.getByRole("dialog").waitFor();
  await scan("settings dialog");
  await page.screenshot({ path: path.join(shots, "settings.png") });
  await page.keyboard.press("Escape");
  await frame.getByRole("button", { name: "Audio", exact: true }).first().click();
  await frame.getByText("Voiceover").first().waitFor();
  await scan("audio panel");
  await frame.getByRole("button", { name: "Project settings", exact: true }).click();
  await scan("project settings");
  await page.evaluate(() => (document.querySelector("iframe").style.width = "820px"));
  await scan("narrow");
  const cut = await frame.evaluate(() =>
    [...document.querySelectorAll(".editor-workspace > *")]
      .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
      .map((element) => element.className.toString().slice(0, 60)),
  );
  check(cut.length === 0, `nothing is cut off at 820 px ${cut.join(" | ")}`);
  await page.screenshot({ path: path.join(shots, "narrow.png") });
  check(offered.size === 0, `no chat or provider set-up offered ${[...offered].join(" | ")}`);
  await page.evaluate(() => (document.querySelector("iframe").style.width = "1400px"));
  const table = [];
  const downloads = [];
  page.on("download", (download) => downloads.push(download));
  let saved = 0;
  const takeDownload = async (timeout) => {
    const end = Date.now() + timeout;
    while (downloads.length <= saved) {
      if (Date.now() > end) throw new Error("nothing was downloaded");
      await page.waitForTimeout(500);
    }
    const download = downloads[saved++];
    const file = path.join(shots, `${saved}-${download.suggestedFilename()}`);
    await download.saveAs(file);
    return file;
  };
  await proveFeatures({
    page,
    frame: () => page.frames()[1],
    takeDownload,
    readExport: async (key) => {
      const file = path.join(shots, `export-${path.basename(key)}`);
      await writeFile(file, Buffer.from(await page.evaluate((k) => window.exported(k), key), "base64"));
      return file;
    },
    run,
    folder: shots,
    report: (name, passed, detail) => {
      table.push({ name, passed, detail });
      check(passed, `${name}${detail ? `: ${detail}` : ""}`);
    },
  });
  await writeFile(path.join(shots, "features.json"), JSON.stringify(table, null, 1));
} catch (error) {
  check(false, error.message);
} finally {
  check(consoleErrors.length === 0, `no console errors ${consoleErrors.slice(0, 20).join(" | ")}`);
  check(external.length === 0, `no requests to other servers ${external.slice(0, 20).join(" ")}`);
  const unexpected = [...missing].filter((name) => !OPTIONAL_FILES.has(name));
  check(unexpected.length === 0, `no missing files ${unexpected.join(" ")}`);
  await browser.close();
  parentServer.close();
  editorServer.close();
}
if (failures.length) {
  console.error(`${failures.length} smoke checks failed.`);
  process.exit(1);
}
