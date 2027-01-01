import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { APPROVED, EIGEN_FILES, permissive, refusedFiles, refusedPackages } from "./licences.mjs";

const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(files: Record<string, string | Buffer>): string {
  const root = path.join(mkdtempSync(path.join(os.tmpdir(), "licences-")), "editor-web");
  made.push(path.dirname(root));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return root;
}

const listed = (name: string, licence: string): [string, { licence: string }] => [
  name,
  { licence },
];

describe("declared licences", () => {
  it("passes permissive ones, including a permissive choice", () => {
    for (const licence of ["MIT", "Apache-2.0", "(MIT OR Apache-2.0)", "GPL-3.0 OR MIT", "0BSD"]) {
      expect(permissive(licence), licence).toBe(true);
    }
  });

  it("passes exactly the approved copyleft components", () => {
    expect(Object.keys(APPROVED)).toEqual([
      "@mediabunny/aac-encoder@1.66.8",
      "@mediabunny/flac-encoder@1.66.8",
      "@mediabunny/mp3-encoder@1.66.8",
      "mediabunny@1.25.3",
    ]);
    expect(refusedPackages(Object.entries(APPROVED).map(([n, l]) => listed(n, l)))).toEqual([]);
  });

  it("refuses everything else that is not permissive", () => {
    const refused = [
      listed("mediabunny@1.26.0", "MPL-2.0"),
      listed("@mediabunny/mp3-encoder@1.25.3", "MPL-2.0"),
      listed("@paper-design/shaders@0.0.76", "SEE LICENSE IN https://example.invalid/LICENSE"),
      listed("some-codec@1.0.0", "LGPL-2.1-or-later"),
      listed("mixed@1.0.0", "MIT AND GPL-3.0"),
      listed("unnamed@1.0.0", ""),
    ];
    expect(refusedPackages(refused)).toHaveLength(refused.length);
  });
});

describe("code compiled into shipped files", () => {
  it("allows FFmpeg only inside the approved encoder", () => {
    const binary = "\0asm Lavc63.25.101";
    expect(refusedFiles([folder({ "assets/mediabunny-aac-encoder-Ab1.js": binary })])).toEqual([]);
    expect(refusedFiles([folder({ "assets/other-Ab1.js": binary })])).toEqual([
      "FFmpeg (LGPL-2.1-or-later) in editor-web/assets/other-Ab1.js",
    ]);
  });

  it("allows Eigen only in the approved runtime files, byte for byte", () => {
    const shipped = fileURLToPath(new URL("../../vendor", import.meta.url));
    expect(refusedFiles([shipped])).toEqual([]);

    const runtime = readFileSync(path.join(shipped, "ort-wasm-simd-threaded.wasm"));
    const moved = folder({ "ort/copy.wasm": runtime });
    const changed = folder({
      "vendor/ort-wasm-simd-threaded.wasm": Buffer.concat([runtime, Buffer.from([0])]),
      "vendor/mediapipe/wasm/vision_wasm_internal.wasm": "N5Eigen19ThreadPoolInterfaceE",
    });
    expect(refusedFiles([moved, changed])).toEqual([
      "Eigen (MPL-2.0) in editor-web/ort/copy.wasm",
      "Eigen (MPL-2.0) in editor-web/vendor/mediapipe/wasm/vision_wasm_internal.wasm",
      "Eigen (MPL-2.0) in editor-web/vendor/ort-wasm-simd-threaded.wasm",
    ]);
  });

  it("refuses what a permissive package declaration would hide", () => {
    const root = folder({
      "ort/runtime.wasm": "N5Eigen19ThreadPoolInterfaceE Eigen::Tensor",
      "vendor/opencv.wasm": "    Eigen:                       YES (ver 3.4.0)",
      "vendor/x/lame.wasm": "LAME3.100",
      "vendor/x/x264.wasm": "x264 - core 164",
      "vendor/ffmpeg-core.wasm": "",
      "notes.txt": "Eigen::Tensor",
    });
    expect(refusedFiles([root])).toEqual([
      "Eigen (MPL-2.0) in editor-web/ort/runtime.wasm",
      "Eigen (MPL-2.0) in editor-web/vendor/opencv.wasm",
      "FFmpeg core (GPL-2.0-or-later) as editor-web/vendor/ffmpeg-core.wasm",
      "LAME (LGPL-2.0-or-later) in editor-web/vendor/x/lame.wasm",
      "x264 (GPL-2.0-or-later) in editor-web/vendor/x/x264.wasm",
    ]);
  });
});

it("passes LAME only in its own file", () => {
  const root = folder({
    "assets/mediabunny-mp3-encoder-a1.js": "Failed to initialize the MP3 encoder.",
    "assets/index-a1.js": "Failed to initialize the MP3 encoder.",
  });
  expect(refusedFiles([root])).toEqual(["LAME (LGPL-2.0-or-later) in editor-web/assets/index-a1.js"]);
});

it("the written notices name the LAME source", () => {
  const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
  const pins = JSON.parse(read("./replacements.json"));
  for (const file of ["./licences/copyleft.txt", "../../NOTICE.md"]) {
    const text = read(file);
    expect(text).toContain(`LAME ${pins.sources.lame.version}`);
    for (const name of ["mp3-encoder", "flac-encoder"]) {
      expect(text).toContain(pins.packages[`@mediabunny/${name}`].version);
    }
  }
});

it("the written notices name the pinned versions", () => {
  const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
  const pins = JSON.parse(read("./replacements.json"));
  const encoder = pins.packages["@mediabunny/aac-encoder"].version;
  const { mediabunny, ffmpeg } = pins.sources;
  expect(APPROVED).toHaveProperty([`@mediabunny/aac-encoder@${encoder}`]);
  expect(APPROVED).toHaveProperty([`mediabunny@${mediabunny.version}`]);
  for (const file of ["./licences/copyleft.txt", "../../NOTICE.md"]) {
    const text = read(file);
    expect(text).toContain(encoder);
    expect(text).toContain(mediabunny.version);
    expect(text).toContain(ffmpeg.commit.slice(0, 12));
  }
});

it("the notices name each approved Eigen file, its bytes and its source", () => {
  const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
  const built = read("./licences/copyleft.txt");
  const listed = [read("../../NOTICE.md"), read("../../THIRD-PARTY-NOTICES.md")];
  for (const { file, sha256, eigen } of EIGEN_FILES) {
    expect(built).toContain(file);
    expect(built).toContain(sha256);
    expect(built).toContain(`/-/archive/${eigen}/`);
    for (const text of listed) {
      expect(text).toContain(file);
      expect(text).toContain(eigen.slice(0, 12));
    }
  }
  const vendored = readFileSync(
    new URL("../../vendor/ort-wasm-simd-threaded.wasm", import.meta.url),
  );
  expect(createHash("sha256").update(vendored).digest("hex")).toBe(EIGEN_FILES[2].sha256);
});
