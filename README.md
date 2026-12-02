# Amble Video Editor

The Amble Video Editor edits video inside Amble. You work in a workspace panel and your Amble
agents edit the same project through Amble's extension tools. Panel edits and agent edits share
one history, so Undo works for both.

The Video Editor ships with the Amble desktop app. This repository holds its source, so you can
read it, build it and contribute to it.

![Video editor with media bin, test-pattern player, clip inspector and multitrack timeline](assets/demo/panel.png)

_The installed editor on Windows with a generated test-pattern clip, cropped to the panel._

## What it does

- Import video, audio and images, and arrange them on a multitrack timeline.
- Trim, split, move and ripple-edit clips; add transitions, markers, titles and captions.
- Adjust transforms, filters, colour and named looks, with keyframes.
- Several projects per workspace, starter templates and a labelled edit history.
- Export in Amble desktop or a browser, including range exports, loudness normalisation and
  silence removal.
- Optional local auto-captions: speech recognition runs on your computer after you download the
  model. No audio is uploaded.

[docs/FEATURES.md](docs/FEATURES.md) and [OVERVIEW.md](OVERVIEW.md) describe the features in
detail.

## Upstream projects

| Project | Licence | What Amble uses | Pinned revision |
| --- | --- | --- | --- |
| [OpenReel](https://github.com/Augani/openreel-video) | MIT | Interface structure and styling: panel arrangement, spacing and size metrics, surface colours and selected-state treatment. No OpenReel code or runtime is copied | [`367d7e90`](https://github.com/Augani/openreel-video/tree/367d7e90b61b5181f9861b852bb8b9d7a7d2954a), reviewed through [`536da3d5`](https://github.com/Augani/openreel-video/tree/536da3d50030274a40f765375f9686529fa222b4) (1.2.1) |
| [Transformers.js](https://github.com/huggingface/transformers.js) | Apache-2.0 | Vendored browser build for local auto-captions | [`4.3.2`](https://github.com/huggingface/transformers.js/tree/4.3.2) |
| [ONNX Runtime Web](https://www.npmjs.com/package/onnxruntime-web) | MIT | Vendored WebAssembly runtime for local auto-captions | npm `1.31.1` |
| Whisper tiny (English), [`Xenova/whisper-tiny.en`](https://huggingface.co/Xenova/whisper-tiny.en) | Apache-2.0 (model card) | Speech model, downloaded on demand and never bundled | `79fb389f` |

The vendored files, their licences and hashes are listed in [vendor/PROVENANCE.json](vendor/PROVENANCE.json)
and [NOTICE.md](NOTICE.md).

## How Amble changes it

The editing engine, project model, history, export path and agent tools are original Amble code.
From OpenReel, Amble took the editor's layout and visual vocabulary and rebuilt them with its own
components.

### Tool calls for Amble agents

Every agent in a workspace can discover the editor's tools with `list_extensions` and run them
with `call_extension`. The editor has no AI chat or model of its own: your Amble agents provide
the AI. Each operation declares its schema, and edits check the project revision, so an agent
cannot overwrite a change it has not seen.

| Operation | What it does |
| --- | --- |
| `get_video_editor` | Inspect the video editor |
| `get_video_capabilities` | Inspect video editor capabilities |
| `list_video_clips` | List video clips |
| `get_video_clip` | Inspect one video clip |
| `apply_video_edit` | Edit the video project |
| `undo_video_edit` | Undo the last video edit |
| `redo_video_edit` | Redo the next video edit |
| `get_video_history` | Read the video edit history |
| `jump_video_history` | Jump in the video edit history |
| `import_workspace_media` | Import media from the workspace |
| `list_video_projects` | List video projects |
| `create_video_project` | Create a video project |
| `open_video_project` | Open a video project |
| `rename_video_project` | Rename a video project |
| `list_video_templates` | List video templates |
| `apply_template` | Apply a video template |
| `list_video_looks` | List video looks |
| `start_video_export` | Start a video export |
| `get_video_export` | Check a video export |
| `cancel_video_export` | Cancel a video export |
| `export_video_subtitles` | Export video captions |
| `get_caption_status` | Check local auto-captions |

The operations are declared in [`shared/`](shared) and handled in [`server/`](server).

### Amble design system and theming

The interface is written in React Native primitives and takes its panel colours from the Amble
host theme, so it follows light and dark mode. OpenReel's published layout numbers (top bar,
inspector width, track-header width, track height) are expressed as tokens in
`client/theme.ts`. Upstream colours, clip colours, logo and branding are not used.

### Native panel integration

- A **Video editor** workspace panel can be docked beside the conversation or in the Explorer.
- **Open video editor** is available from Command Center.
- Imported media is copied into the add-on's data directory on the host computer; exports are
  rendered in the viewing desktop app or browser and saved back to that computer.
- On a phone the panel shows an availability state, because the canvas editor and export need
  Amble desktop or a browser.

### Files adapted from OpenReel

These files re-express OpenReel's layout and styling. No upstream file is copied verbatim.
Everything else is original Amble code, apart from the vendored runtime in `vendor/`.

- `client/theme.ts`, `client/ui.tsx`
- `client/layout/rail.tsx`, `client/layout/action-rail.tsx`, `client/layout/shell.tsx`,
  `client/layout/topbar.tsx`, `client/layout/preview.tsx`, `client/layout/inspector.tsx`
- `client/timeline/Track.tsx`, `client/timeline/toolbar.tsx`, `client/timeline/Timeline.tsx`
- `client/inspector/visual-controls.tsx`
- `client/export/dialog.tsx`, `client/projects/panel.tsx`, `client/history/panel.tsx`,
  `client/timeline/shortcut-help.tsx`

## Install

The Video Editor is bundled with the Amble desktop app. It is listed under
**Settings > Plugins**; enable it there if it is off, then open it from workspace panels or
**Open video editor** in Command Center. Plugins run trusted code with the host user's access,
so review the source before you enable one.

To run a build from this repository instead, place the folder on the computer that runs the
Amble host and install it from **Settings > Plugins** by entering the folder path.
Requirements are in [`amble-plugin.json`](amble-plugin.json).

## Build and test

The add-on imports the Amble plugin SDK (`@amble/plugin`), which is developed in the Amble
repository and is not yet published to npm. Check this repository out at
`app/extensions/video-editor` inside an Amble checkout, install that workspace's dependencies,
then run:

```bash
npx tsc --noEmit -p tsconfig.json   # type check
npx vitest run                      # unit tests
```

The host loads the TypeScript sources directly; there is no separate build step. The files in
`vendor/` were built outside the repository; [vendor/PROVENANCE.json](vendor/PROVENANCE.json)
records the build command, versions and hashes.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately as described in
[SECURITY.md](SECURITY.md).

## Licence

Amble's code in this repository is released under the [MIT License](LICENSE). OpenReel's MIT
licence is kept in [LICENSE-openreel](LICENSE-openreel). The vendored runtime in `vendor/` keeps
its own licences: Transformers.js and its bundled packages (Apache-2.0, MIT, BSD-3-Clause, ISC)
and ONNX Runtime Web (MIT). The ONNX Runtime WebAssembly binary also contains third-party code
listed in [vendor/ThirdPartyNotices-onnxruntime.txt](vendor/ThirdPartyNotices-onnxruntime.txt),
including Eigen under the Mozilla Public License 2.0. [NOTICE](NOTICE) summarises them,
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) covers the vendored runtime and
[NOTICE.md](NOTICE.md) gives the full detail.
