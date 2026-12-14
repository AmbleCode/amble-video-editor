// Installs a built archive with Amble's own add-on installer, then asks the desktop app's add-on
// server for every file of the editor interface. Run inside an Amble checkout whose server is built:
//
//   node tools/package/install-check.mjs <Amble checkout> <archive.zip>
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const amble = path.resolve(process.argv[2]);
const archive = await readFile(path.resolve(process.argv[3]));
const app = path.join(amble, "app");
const require = createRequire(path.join(app, "package.json"));
const esbuild = require("esbuild");
const load = (file) => import(pathToFileURL(file).href);

const home = await mkdtemp(path.join(os.tmpdir(), "amble-editor-install-"));
try {
  const { installAddonDownload } = await load(
    path.join(
      app,
      "packages/server/dist/server/features/plugin-inventory/addon-download/install.js",
    ),
  );
  const { version } = JSON.parse(
    await readFile(path.join(app, "extensions/video-editor/package.json"), "utf8"),
  );
  const name = `video-editor-${version}.zip`;
  const release = `https://github.com/AmbleCode/amble-releases/releases/download/video-editor-v${version}`;
  const sha256 = createHash("sha256").update(archive).digest("hex");
  let installed = null;
  await installAddonDownload({
    home,
    request: {
      id: "video-editor",
      version,
      url: `${release}/${name}`,
      checksumsUrl: `${release}/SHA256SUMS-video-editor.txt`,
      sha256,
    },
    // Nothing is fetched from the network: the built archive answers its own address.
    fetcher: async (url) => {
      const body = String(url).endsWith(".zip") ? archive : `${sha256}  ${name}\n`;
      const response = new Response(body);
      Object.defineProperty(response, "url", { value: String(url) });
      return response;
    },
    plugins: {
      inspectDirectory: async (directory) => {
        const manifest = JSON.parse(
          await readFile(path.join(directory, "amble-plugin.json"), "utf8"),
        );
        return { id: manifest.id };
      },
      installDirectory: async (input) => {
        installed = input.path;
        return { id: "video-editor" };
      },
    },
  });
  if (!installed) throw new Error("The installer did not install the archive.");
  console.log(`installed ${name} (${archive.length} bytes) with Amble's installer`);

  const bundled = path.join(home, "addon-web.mjs");
  await esbuild.build({
    entryPoints: [
      path.join(app, "packages/desktop/src/features/plugin-inventory/addon-web/index.ts"),
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: bundled,
  });
  const { createAddonWebServer } = await load(bundled);
  const server = createAddonWebServer({
    addonsDirectory: path.join(home, "none"),
    downloadsDirectory: path.join(home, "addons"),
    ancestors: ["paseo:"],
  });
  const status = await (
    await server.respond(new URL("paseo://app/addon-web-status/video-editor"))
  ).json();
  if (!status.installed) throw new Error("The desktop app does not find the installed interface.");
  const { files } = JSON.parse(
    await readFile(path.join(installed, "editor-web/manifest.json"), "utf8"),
  );
  const refused = [];
  for (const file of Object.keys(files)) {
    const address = new URL(
      `${status.origin}/${file.split("/").map(encodeURIComponent).join("/")}`,
    );
    if ((await server.respond(address)).status !== 200) refused.push(file);
  }
  if (refused.length) throw new Error(`Refused: ${refused.slice(0, 10).join(", ")}`);
  console.log(`the desktop add-on server serves all ${Object.keys(files).length} listed files`);
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 3 });
}
