# Notice

Video editor is an Amble extension downloaded on demand from Settings > Plugins. It is not part
of the mobile app, and it can be disabled or removed.

## Copyleft components (owner decisions 2026-12-16 and 2026-12-17)

This add-on contains three copyleft components. The owner
approved these three, for this add-on only, on the condition that they do not affect the Amble
product and that Amble's own code stays Apache-2.0. None is in the Amble app or its installers;
Amble downloads this add-on separately, when a person asks for it.

| Component                                                                                        | Version | Licence                                                                   | Corresponding source, shipped in the add-on                                                              |
| ------------------------------------------------------------------------------------------------ | ------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [mediabunny](https://github.com/Vanilagy/mediabunny)                                             | 1.25.3  | MPL-2.0                                                                   | `editor-web/source/mediabunny-1.25.3.tgz` and `editor-web/source/mediabunny@1.25.3.patch`                                                                |
| [@mediabunny/aac-encoder](https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder) | 1.66.8  | MPL-2.0; its WebAssembly contains FFmpeg's AAC encoder, LGPL-2.1-or-later | `editor-web/source/mediabunny-aac-encoder-1.66.8.tgz` and `editor-web/source/ffmpeg-60a2818f76dc.tar.gz` |
| [@mediabunny/mp3-encoder](https://github.com/Vanilagy/mediabunny/tree/main/packages/mp3-encoder) | 1.66.8  | MPL-2.0; its WebAssembly is LAME 3.100, LGPL-2.0-or-later (owner approved 2026-12-30)  |
| [@mediabunny/flac-encoder](https://github.com/Vanilagy/mediabunny/tree/main/packages/flac-encoder) | 1.66.8 | MPL-2.0; its WebAssembly is libFLAC, BSD-3-Clause (owner approved 2026-12-30)        |

The full MPL-2.0 and LGPL-2.1 texts, the FFmpeg revision, the build commands and how to replace the
LGPL part with your own version are in `editor-web/THIRD-PARTY-NOTICES.txt` under _Copyleft
components_. The build (`tools/editor-ui/licences.mjs`) fails on any other software package that is
not permissively licensed, and on the FFmpeg, Eigen, LAME and x264 markers it looks for inside
script and WebAssembly files. Fonts and emoji artwork keep their own font and CC-BY licences, listed
in the same notices file.

**Eigen (MPL-2.0), approved 2026-12-17**, compiled unmodified into these three files and no others.
The build pins each by SHA-256 and refuses Eigen anywhere else.

| File                                                         | Eigen revision (https://gitlab.com/libeigen/eigen) |
| ------------------------------------------------------------ | -------------------------------------------------- |
| `editor-web/ort/ort-wasm-simd-threaded.jsep.wasm`            | `1d8b82b0740839c0de7f1242a3585e3390ff5f33`         |
| `editor-web/vendor/mediapipe/wasm/vision_wasm_internal.wasm` | `4c38131a16803130b66266a912029504f2cf23cd`         |
| `vendor/ort-wasm-simd-threaded.wasm`                         | `1d8b82b0740839c0de7f1242a3585e3390ff5f33`         |

The licence text, source archive addresses and the patches ONNX Runtime applies to code a
WebAssembly build does not compile are in `THIRD-PARTY-NOTICES.md` and in
`editor-web/THIRD-PARTY-NOTICES.txt`.

## The desktop editor interface (`editor-web/`, 2026-12-14)

The desktop editor is the OpenReel editor itself (MIT, `Augani/openreel-video`, version 2.0.5,
commit `086bfbd0336e4661cfd4b46ffa8fd750ec90632a`, Copyright (c) 2024-2026 Augustus Otu and
Contributors), built by `tools/editor-ui/build.mjs` from that pinned source with the changes listed
in `tools/editor-ui/changes.mjs`: the AI chat, provider and key settings, stock, cloud templates,
collaboration, sharing and analytics screens are removed, and the Amble bridge is added. The build
output is not committed. It carries its licence as `editor-web/LICENSE.txt` and the licences of the
packages, fonts, emoji artwork and models it actually contains as
`editor-web/THIRD-PARTY-NOTICES.txt`. The models and their runtimes are pinned in
`tools/editor-ui/models.json`. OpenReel?s website demos are excluded from the add-on. Fonts without a recorded licence are left out (one extra JetBrains
Mono file and two Helvetiker typeface files). The desktop app serves this folder
from its own origin with no network access. The v2.0.5 build takes the upstream timeline,
preview, seek, undo and export changes from the pinned source. OpenReel?s public web cache,
installers and website demos are outside this build. The upstream package licence is still MIT.
Mediabunny?s version is unchanged, and its exact OpenReel patch now travels with the source.

The sections below describe the previous editor, which this package still contains for the browser
app, older desktop apps and reopening earlier projects.

## Original code and the OpenReel UI port

The engine, document model, undo/redo, RPCs, agent tools and every file not listed below
are original Amble code. The previous editor imports no OpenReel, OpenCut, OpenScene, MakeMyClip,
FFmpeg, Fabric, GSAP or Mediabunny code and no codec binary; the one exception is the vendored speech
recognition runtime described under _Local auto-captions_ below. The desktop editor interface is
different: see _Copyleft components_ above.

Owner decision (2026-11-03): the editor's UI is a near 1:1 port of the OpenReel editor
(MIT, `Augani/openreel-video`, commit `367d7e90b61b5181f9861b852bb8b9d7a7d2954a`, Copyright
(c) 2024-2026 Augustus Otu and Contributors; full text in `LICENSE-openreel`), recoloured to
the Amble/host palette with no upstream logo or brand. What is adapted is **UI structure and
styling**: panel arrangement (top bar with centred title, flush left tool rail, tool panel |
player | inspector, bottom timeline), spacing/size metrics taken from its CSS variables
(top bar, inspector width, track-header width, track height, workspace padding), the layered
surface vocabulary (bg / bg-1 / bg-2 / bg-3, accent-soft, track-bg, stage-bg) and the
selected-state treatment (soft accent fill). It is re-expressed in this package's React
Native primitives; no upstream TSX/CSS file is copied verbatim and no upstream runtime is
imported. Files adapted so far:

- `client/theme.ts` (tokens, metrics), `client/ui.tsx` (button, tab and icon-button styling)
- `client/layout/rail.tsx`, `client/layout/action-rail.tsx`, `client/layout/shell.tsx`,
  `client/layout/topbar.tsx`, `client/layout/preview.tsx`, `client/layout/inspector.tsx`
- `client/timeline/Track.tsx`, `client/timeline/toolbar.tsx`
- `client/inspector/visual-controls.tsx` (section, chip and toggle styling)
- `client/export/dialog.tsx`, `client/projects/panel.tsx`, `client/history/panel.tsx`,
  `client/timeline/shortcut-help.tsx` (dialog radius, shadow, selected-state colour)

**2026-11-23 review of OpenReel 1.0.0 and 1.1.0** (`Augani/openreel-video` v1.1.0, commit
`b358fabb45ed3e3c19a4d518b09b61660dff6bed`, 8 commits after the `367d7e90` pin). Nothing was
copied or imported. 1.1.0 restyles the editor as a flat "reference workspace" (no card gaps or
radii, 53px rail, 12px text). Only published layout numbers and token names were taken, as before:
top bar 44px (`--topbar-h`), inspector 320px (`--inspector-w`), timeline track-header 169px
(`--tl-rail`) and a timeline well one step darker than its panels (`--tl-bg`), expressed as
`LAYOUT.topbarHeight`, `LAYOUT.inspectorWidth`, `LAYOUT.trackHeaderWidth` and `tokens.tlBg` in
`client/theme.ts`, with the timeline scroller in `client/timeline/Timeline.tsx` using `tlBg`. Not
adopted: the flat, gapless panel treatment (Amble keeps its card rhythm and 64px labelled rail), the
upstream colours and clip colours (the host palette decides), and every new 1.0/1.1 feature (ACES,
.prproj import, Dolby Digital, spectral editing, watch folders, live plugin inserts), which are
engine behaviour and are not ported. The compact top bar was also changed to give the title its own
row so Export and the other actions stay on screen at 390px; that is Amble's own layout fix, not an
upstream port. Licence unchanged (MIT, `LICENSE-openreel`).

**2026-11-29 review of OpenReel 1.2.0 and 1.2.1** (commit
`536da3d50030274a40f765375f9686529fa222b4`). Nothing was copied or imported. The layout numbers
above (`--topbar-h`, `--inspector-w`, `--tl-rail`, `--tl-bg` of the reference workspace) are
unchanged. The 1.2.1 change to the upstream stylesheet replaces hard-coded dark colours with tokens
so that light mode is readable; this package already takes its panel colours from the host theme.
The new 1.2.0 editing, audio, picture and delivery features are engine behaviour and are not ported.
This was a comparison of source and tokens, not of rendered screens. Licence unchanged (MIT,
`LICENSE-openreel`).

**2026-12-03 review through OpenReel 1.2.5** (commit
`b8f00fd2f1aa3b40baaf5730eb34ca7ca1cd396f`, upstream HEAD; tracked as `vendor/openreel-b8f00fd`
with `docs/architecture/upstreams/openreel/`). Nothing was copied or imported. 1.2.2 was a
domain/web-editor notice release; 1.2.4 and 1.2.5 add editor languages (French, Czech, Turkish,
Vietnamese over a 7,221-message catalogue shared by OpenReel Video, Image, Studio and the desktop
app). The translations are not ported: the extension's strings are its own and stay English for
now. 1.2.1's light-mode contrast fix (`--fg-3`, `--fg-muted`) needs no action because every panel
colour comes from the host `PluginTheme`.

The 1.2.5 stylesheet has the 1.0 layout numbers again (`--topbar-h` 40/36, `--inspector-w` 360,
`--tl-rail` 196/168, `--tl-track` 46/56); the 1.1.0 reference-workspace numbers were not carried
forward upstream. Amble keeps the 1.1 values it adopted in the review above (44 / 320 / 169 / 48):
they are now this package's settled layout, the difference is small, and shrinking the inspector
and top bar would be a visible change with no benefit. Other upstream changes in this range are
engine behaviour, the i18n catalogue, e2e suites and desktop packaging, none of which is ported.
Licence unchanged (MIT, `LICENSE-openreel`, same text and hash at both revisions).

**Ported tests (2026-12-21).** Ten test files, named `*.openreel.test.ts`, are adapted from the
unit tests of OpenReel at commit `367d7e90b61b5181f9861b852bb8b9d7a7d2954a` (MIT,
`Augani/openreel-video`, Copyright (c) 2024-2026 Augustus Otu and Contributors; full text in
`LICENSE-openreel`). Each file names the upstream test it comes from in its first lines. Only test
cases and their expected values are carried over, re-written against this package's own engine and
document model; no OpenReel source file is copied or imported. The files are not published in the
add-on (the `files` list excludes `*.test.ts`). The list of what was inherited, skipped and why is
`docs/test-inheritance.md`.

Field names, ranges and enumerations (blend modes, easing names and similar) are common
graphics terms chosen independently. The candidate review, licence texts and hashes are in
`docs/research/agent-video-editing-20261024/` of the Amble repository. Importing any upstream
package or code needs a prior licence check recorded here (owner decision 2026-11-03); none
has been imported.

## Added after the UI port (2026-11-04)

Range-limited export, master loudness and limiter, silence removal and the MP4 fast path are
original code written for this package and import nothing from OpenReel or any other project.
`client/audio/master.ts` implements ITU-R BS.1770 loudness from the public filter definition;
`client/export/mp4-muxer.ts` writes ISO base media files from ISO/IEC 14496-12 and 14496-14.
These features use no codec, FFmpeg, GPL/LGPL or other third-party code. During development the output was
cross-checked with locally installed ffprobe/ffmpeg and the installed Chrome and Edge; none of
those is part of this package or distributed with it.

## Local auto-captions: vendored runtime and the speech model (2026-11-04)

Owner decision (2026-11-04): local auto-captions are allowed if the recognition runtime and the
model weights are MIT or Apache-2.0, checked against the actual licence texts. This is the only
third-party code and data in the package. The package has **no npm dependency** for it: the
browser build was produced in a temporary directory outside the repository (npm, then esbuild)
and only the built files are kept, under `vendor/`, with their licences and
`vendor/PROVENANCE.json` (versions, build command, sizes, SHA-256).

| Component                                                                    | Version             | Licence                                                           | What is kept                                                                                                                                      |
| ---------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| @huggingface/transformers (huggingface/transformers.js)                      | 4.3.2               | Apache-2.0 (full text read: `vendor/LICENSE-transformers.js.txt`) | its `dist/transformers.web.min.js` browser build, bundled into `vendor/transformers-lyre.js`                                                      |
| onnxruntime-web (microsoft/onnxruntime)                                      | 1.31.1              | MIT (full text read: `vendor/LICENSE-onnxruntime.txt`)            | `ort.wasm.bundle.min.mjs` (inlined into the bundle), `ort-wasm-simd-threaded.mjs` and the CPU `ort-wasm-simd-threaded.wasm`                       |
| @huggingface/jinja, @huggingface/tokenizers                                  | 0.5.11, 0.2.0       | MIT, Apache-2.0                                                   | bundled into `transformers-lyre.js` (`vendor/LICENSE-huggingface-*.txt`)                                                                          |
| onnxruntime-common, protobufjs, long, flatbuffers, platform, guid-typescript | see PROVENANCE.json | MIT, BSD-3-Clause, Apache-2.0, Apache-2.0, MIT, ISC               | bundled into `transformers-lyre.js` (texts in `vendor/LICENSE-*.txt`; guid-typescript ships no licence file and declares ISC in its package.json) |

What is **not** here: `sharp` (an image library whose binaries include LGPL libvips) is replaced by
an empty stub in the browser build and is not shipped; `onnxruntime-node`, the WebGPU/JSEP
WebAssembly and every native binary are absent. Nothing LGPL, GPL or AGPL is in `vendor/`.

The ONNX Runtime WebAssembly binary statically contains third-party code listed in Microsoft's
`ThirdPartyNotices` (`vendor/ThirdPartyNotices-onnxruntime.txt`, kept verbatim). Most of it is
permissive (BSD, Apache-2.0, MIT, zlib). The exception is Eigen (MPL-2.0), which the owner approved;
see _Copyleft components_ above.

**Model** (downloaded on demand, never bundled): `Xenova/whisper-tiny.en`, the ONNX conversion of
`openai/whisper-tiny.en`, revision `79fb389fc764e7c395bd330e9531d9d32ada7049`. Both model cards declare `license: apache-2.0`
(the OpenAI whisper source repository itself is MIT). Neither model repository contains a licence
file, so the card metadata is the stated licence; the Apache-2.0 text is kept in
`vendor/LICENSE-transformers.js.txt`. The seven files used, with the sizes and SHA-256 checked on
download, are pinned in `shared/captions.ts`: `onnx/encoder_model_quantized.onnx`
(`8cc3c6f8563d1b3fbd2c5af9f64c2bed8b020bc593c402d1ef53b9f08fbf1b90`) and
`onnx/decoder_model_merged_quantized.onnx` (`dbb2e063b7fbc41d9803b9698f93ecb035c50cbb3fb87b56cb131e4a5eb99059`)
match the hashes Hugging Face lists for those files. The model is fetched only after the person
presses Download, from `huggingface.co`, into the plugin data directory.

In the desktop app the three runtime files are served to the app's own window from the installed
add-on folder (`/addon-runtime/video-editor/`, only when they match `vendor/PROVENANCE.json`). The
bytes, the licences shipped beside them and this notice are unchanged; nothing new is distributed.

Vendored files (also in `vendor/PROVENANCE.json`):

| File                                 | Bytes      | SHA-256                                                            |
| ------------------------------------ | ---------- | ------------------------------------------------------------------ |
| `vendor/transformers-lyre.js`        | 545,355    | `9386ecd3ed56a69f7be11ef32d3d352429fb9a2a20a67d7cd9f156d1c52a90c8` |
| `vendor/ort-wasm-simd-threaded.mjs`  | 24,738     | `30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3` |
| `vendor/ort-wasm-simd-threaded.wasm` | 14,848,852 | `4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d` |

## Runtime and dependencies

The package declares no npm runtime dependency. The previous editor's panel and export path use
browser platform APIs (canvas, media elements, `MediaRecorder`) supplied by the viewing Electron or
browser client and bundle no codec. The desktop editor interface bundles the packages listed in
`editor-web/THIRD-PARTY-NOTICES.txt`, including the AAC encoder above. `@amble/plugin`, React and
React Native are provided by the host and keep their own licenses. Development
tools (TypeScript, Vitest, Zod types) are listed as devDependencies and are not
distributed in the package.

If a future version adds a media engine (for example an OpenReel adapter),
that dependency belongs in this package only and needs its own license review.
Do not add FFmpeg core/WASM or any GPL/LGPL-uncertain runtime without that
review.

## Terms

The original code in this package is licensed under the Apache License 2.0; see `LICENSE`
(Copyright 2026 Amble Contributors). The MIT licenses of OpenReel and the other
candidates named above apply only to those projects. The OpenReel UI port and the desktop editor
interface include OpenReel: its MIT licence and copyright notice are kept in `LICENSE-openreel` and
`editor-web/LICENSE.txt` and travel with the package. The other third-party code and data keep
their own licences, listed in `THIRD-PARTY-NOTICES.md`, `vendor/` and
`editor-web/THIRD-PARTY-NOTICES.txt`.
