// Run by build.mjs from apps/web/amble inside the editor checkout: the editor's own Vite config,
// with Amble's entry point and the changes listed in changes.mjs.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vite";
import base from "../vite.config";
import { REMOVED_MODULES, rename, REWRITES } from "./changes.mjs";

const staging = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(staging, "..");
const checkout = path.resolve(app, "../..");
const slashed = (value) => value.replaceAll("\\", "/");
const source = slashed(path.join(app, "src"));
const removed = slashed(path.join(staging, "src/removed.tsx"));
const toolGroups = slashed(path.join(checkout, "packages/agent/src/tool-groups.desktop.ts"));
const noGsap = slashed(path.join(staging, "src/no-gsap.ts"));

const replaced = slashed(path.join(staging, "replaced/node_modules"));
const replacements = JSON.parse(
  readFileSync(path.join(staging, "replacements.json"), "utf8"),
).packages;
const compat = slashed(path.join(staging, "mediabunny-compat.mjs"));
/** A file of the editor's that imports mediabunny, so both resolve to the one copy it installed. */
const mediabunnyUser = slashed(
  path.join(checkout, "packages/core/src/export/browser-audio-codec.ts"),
);

// Shared by the main and worker builds; workers are bundled while the main build runs.
const applied = new Set();

function ambleChanges({ worker = false } = {}) {
  return {
    name: "amble-editor-changes",
    enforce: "pre",
    async resolveId(specifier, importer, options) {
      if (!importer || specifier.startsWith("\0")) return null;
      if (specifier === "amble:audio-export") return `${staging}/src/audio/export-audio.ts`;
      if (Object.hasOwn(replacements, specifier)) {
        return `${replaced}/${specifier}/${replacements[specifier].entry}`;
      }
      if (specifier === "mediabunny") {
        const from = slashed(importer);
        if (from.startsWith(`${replaced}/@mediabunny/`)) return compat;
        if (from === compat) {
          return this.resolve(specifier, mediabunnyUser, { ...options, skipSelf: true });
        }
      }
      if (specifier === "gsap" || specifier === "gsap/MotionPathPlugin") return noGsap;
      // The editor's own variant for native bundles: tool groups are imported plainly. Loading them
      // on demand makes their files wait on the entry script while it waits on them.
      if (specifier === "./lazy-tool-groups") return toolGroups;
      const found = await this.resolve(specifier, importer, { ...options, skipSelf: true });
      if (!found) return null;
      const file = slashed(found.id).replace(/\.tsx?$/u, "");
      const name = REMOVED_MODULES.find((module) => file === `${source}/${module}`);
      if (!name) return null;
      return removed;
    },
    transform(code, id) {
      const file = slashed(path.relative(checkout, id.split("?")[0]));
      const interfaceFile = file.startsWith("apps/web/src/") && /\.tsx?$/u.test(file);
      if (!Object.hasOwn(REWRITES, file)) return interfaceFile ? rename(code) : null;
      applied.add(file);
      const changed = REWRITES[file].reduce((text, [from, to]) => {
        const next = text.replace(from, to);
        if (next === text) throw new Error(`${file} no longer contains ${from}`);
        return next;
      }, code);
      return interfaceFile ? rename(changed) : changed;
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        const next = html
          .replace('src="/src/main.tsx"', 'src="/amble/src/main.tsx"')
          .replace(/<link rel="(?:icon|manifest|apple-touch-icon)"[^>]*>\s*/gu, "")
          .replace(/<title>[^<]*<\/title>/u, "<title>Video editor</title>");
        if (!next.includes("/amble/src/main.tsx"))
          throw new Error("index.html has no entry to replace");
        return next;
      },
    },
    buildEnd(error) {
      if (error || worker) return;
      for (const name of REMOVED_MODULES) {
        if (!existsSync(`${source}/${name}.tsx`) && !existsSync(`${source}/${name}.ts`)) {
          throw new Error(`${name} no longer exists`);
        }
      }
      if (!existsSync(toolGroups)) throw new Error("The plain tool-group loader no longer exists");
      const unused = Object.keys(REWRITES).filter((file) => !applied.has(file));
      if (unused.length) throw new Error(`Changes not applied to: ${unused.join(", ")}`);
    },
  };
}

/** Records what was bundled, for the notices. Workers are bundled separately, so they use it too. */
function bundledModules() {
  return {
    name: "amble-bundled-modules",
    generateBundle(_options, bundle) {
      const ids = Object.values(bundle).flatMap((item) =>
        item.type === "chunk" ? Object.keys(item.modules) : (item.originalFileNames ?? []),
      );
      appendFileSync(process.env.AMBLE_MODULES, ids.map((id) => `${id}\n`).join(""));
    },
  };
}

export default defineConfig(
  mergeConfig(base, {
    base: "./",
    root: app,
    publicDir: path.join(staging, "public"),
    plugins: [ambleChanges(), bundledModules()],
    worker: { plugins: () => [ambleChanges({ worker: true }), bundledModules()] },
    build: {
      outDir: process.env.AMBLE_OUT_DIR,
      emptyOutDir: true,
      sourcemap: false,
    },
  }),
);
