# Amble video editor extension

An Amble plugin installed from this repository; the Amble installer does not include it. It can be disabled or removed,
and Amble works normally without it. The mobile app does not carry it. Everything below lives in this package only; Amble core
keeps just the generic mechanism that advertises an installed, enabled extension's
declared operations to agents (see
[`agent-extension-tools`](https://github.com/AmbleCode/Amble/blob/main/app/packages/server/src/features/agent-tools/agent-extension-tools/README.md)).

It edits imported footage in a main workspace panel while the workspace's existing Amble
agent edits the same project through native tools. It does not add an AI chat, model
picker, provider key or second orchestration loop.

The engine, document model, history and agent tools are original Amble code. The editor's UI
structure and styling include MIT-licensed work (see `NOTICE.md` and `LICENSE-openreel`)
and recoloured to the host palette; no third-party editor runtime, FFmpeg/Fabric/model dependency or
codec binary is imported. See the research
record and _OpenReel UI port_
below.

## The desktop editor

`index.client.tsx` registers `client/editor-panel.tsx`. When the desktop app answers
`/addon-web-status/video-editor`, the panel frames `editor-web/` (served by the app from
`paseo://addon-video-editor`, no network). Otherwise it shows the previous editor described below.

| Part                                               | Where                                                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Serving the built files (size and SHA-256 checked) | Amble: `app/packages/desktop/src/features/plugin-inventory/addon-web`                  |
| Panel side: files, saving, agent calls             | `client/editor-frame.tsx`, `client/editor-host.ts`                                     |
| Frame side, compiled into the editor               | `editor-ui-src/`                                                                       |
| Storage and agent operations                       | `server/actions/editor.ts`, `server/editor-project-store.ts`, `server/editor-calls.ts` |
| Bringing over earlier projects                     | `shared/editor-import.ts`                                                              |
| Building `editor-web/`                             | `tools/editor-ui/build.mjs`                                                            |

## Installing

```sh
amble plugin install github:AmbleCode/amble-video-editor --ref <release commit>
```

A release commit is this repository's plugin files plus the built `editor-web/`, made by CI with
`tools/package/git-release.mjs` and kept on the `release` branch. Installing needs only Git: nothing
is built or downloaded from anywhere else. The commit holds about 150 MB (about 80 MB to download), mostly
models; the largest file is about 30 MB.

Building on each computer instead was rejected: it needs Node, pnpm, a second checkout of the
editor with all its dependencies, several GB of memory and downloads from third parties.

The default branch holds source only, so installing it is refused (the `build` entry in
`amble-plugin.json` checks for the built interface). That also means `amble plugin update` on a
direct install, which looks at the default branch, keeps the installed version; installing through
Amble's plugin list follows the list's pinned commit.

To build the interface by hand (the output is not committed to this branch):

```sh
git -C <checkout> checkout <commit in tools/editor-ui/upstream.json>
pnpm --dir <checkout> install --frozen-lockfile --ignore-scripts
node tools/editor-ui/build.mjs --upstream <checkout>
```

Saved editor projects live in `<data>/editor/`, keyed by workspace; the previous editor's files in
`<data>/projects/` are only read. Once the desktop editor has saved a project, the previous editor
shows its earlier copy read-only (`VIDEO_EDITOR_MOVED`). Agents use `find_video_editor_tools`,
`run_video_editor_tool` and `get_video_editor_result`; they need the panel open. Besides the
editor's own tools there are `undo` and `redo` for the steps of the current session. The editor's
local recovery copies are never offered: the computer's saved project is the only source.

A release commit carries the models the editor needs, each pinned by size and SHA-256 in
`tools/editor-ui/models.json`: speech recognition for automatic captions (Whisper tiny), person
segmentation for background removal, face landmarks for face-reaction multicam switching and voice
activity detection. Stabilisation and 3D text work without any download. Nothing is fetched while the
editor runs.

The desktop app asks before the editor records: camera and microphone once per open editor, and for
the screen the person chooses which screen or window each time.

Not available:

- The FFmpeg fallback for less common formats, and the jobs that depend on it (their import and
  proxies, fallback audio extraction, probing several audio streams, Dolby encoding). The FFmpeg
  build the editor uses is GPL-licensed and is not shipped.
- The larger Whisper model. It is about 760 MB.
- Helvetiker 3D typefaces (no recorded licence); Droid Sans is used instead.
- AI generation and chat, provider and API-key set-up, stock footage, online templates,
  collaboration and cloud text to speech.

Undo history is not kept after a project is closed. The animation library gsap is not built in (its
licence is not an open-source one); the motion-path panel works without it.

## Building and testing in this repository

This repository does not build on its own: the plugin SDK and the desktop app's content policy come
from AmbleCode/Amble. CI places it in an Amble checkout at the
commit named in `.github/workflows/ci.yml` and works there. To do the same by hand:

```sh
node tools/package/overlay.mjs <Amble checkout at that commit>
cd <Amble checkout>/app && npm ci --ignore-scripts && npm run postinstall && npm run build:server
cd extensions/video-editor && npx tsc --noEmit -p tsconfig.json && npx vitest run
```

The paths under `app/extensions/video-editor` in the commands below refer to that checkout.
The `files` list in `package.json` says what a release commit holds.

## What is implemented

- Import a local video, audio or image into the plugin's host-owned data directory in
  bounded chunks. Workspace files can be imported explicitly through the existing file
  gateway. Originals are retained; missing originals are reported and can be relinked.
- A main workspace panel in a card layout: tool rail (Media, Text with title templates, Graphics with
  shapes, stickers and SVG, Effects, Transitions, Captions), Player card with timecode and
  transport buttons, a tabbed inspector (Transform, Color, Effects, Audio, Speed,
  Animate, Text, Project, and Shape for a selected shape; Speed, Animate, Text and Shape are real, see below; others may be placeholders), and a
  multitrack timeline with track headers (eye, mute, solo, lock and a track menu),
  clip menus, multi-select, split/delete and multitrack titles.
- One canonical document and undo/redo history. Manual panel edits and agent edits use
  the same handler and revision. Undo/redo is shared in both directions.
- Agent discovery through optional `agent` metadata on the plugin's `defineRpc`
  contracts. `get_video_editor`, `apply_video_edit`, `undo_video_edit`,
  `redo_video_edit`, `import_workspace_media`, `start_video_export`,
  `get_video_export`, `cancel_video_export` and the read-only `get_video_capabilities`
  and `get_video_clip` appear through Amble's existing `list_extensions`/`call_extension`
  tools. `get_video_capabilities` reports the limits, enumerations, ranges and which
  features are implemented, so an agent only uses what exists.
- Durable project, history and export-job records in `server.host.dataDirectory`.
- Bounded export jobs: the open panel claims a queued job, renders with canvas,
  WebCodecs-backed media elements and `MediaRecorder`, reports progress, uploads the
  result back to the host store, and preserves unknown/failed outcomes instead of
  silently retrying.

- Project schema version 2. A stored v1 project is read and upgraded in memory; the
  next write stores v2 and the v1 file stays as the previous copy. Version 2 adds
  optional fields (transform, filters, colour, keyframes, transitions, speed, audio
  settings, markers, subtitles, shape and adjustment clips and more) that older
  projects simply do not have. Those fields are stored and validated but the editor
  does not act on them yet except where a feature below says so: the current renderer
  and panel still cover only what is listed under Limits.

The private chunk, claim, heartbeat and store RPCs are not advertised to agents.
Generic plugin RPC remains owner-only; Developer and app-only sessions are denied by
the existing host authority.

## Try it

Review the source first: plugins are trusted, unsandboxed code. Packaging, the
catalogue listing and the demo placeholder are described under _Packaging_ below.

```sh
cd app/extensions/video-editor
npm install
npm run typecheck
npm test
```

Extensions must be turned on for the computer (Settings > Plugins, owner only). Then use the existing Plugins workflow on an Amble v0.2.0-or-newer development host:

```sh
amble-foundation plugin check /absolute/path/to/v020-media-extensions/app/extensions/video-editor --amble-version 0.2.0 --json
amble-foundation plugin install /absolute/path/to/v020-media-extensions/app/extensions/video-editor
```

Enable only the installation you reviewed. Open **Video editor** from the workspace
panel or **Open video editor** in the command center.

1. Import a short video and add it to the timeline.
2. Ask an existing workspace agent to call `list_extensions`, inspect
   `get_video_editor`, and call `apply_video_edit` with an `add_title` or
   `trim_clip` operation and the returned revision. The panel polls the same project.
3. Undo the agent edit manually, then make a manual cut and ask the agent to read
   the new revision.
4. Export WebM or MP4 (MP4 is offered when the browser can encode H.264). If the panel is open, it claims and renders the queued job. Save the
   completed output from **Exports**.

## Tracks and clip operations

Operations (all go through `apply_video_edit` and batches; each rejection has a
`VIDEO_EDITOR_*` code that `client/format.ts` explains):

| Operation                                                    | Behaviour                                                                                                                                       |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `add_track {kind, name?, index?}`                            | Adds a video, audio or title track (`V2`, `A2`, `T2`, ...). At most 12 tracks (`VIDEO_EDITOR_TRACK_LIMIT`).                                     |
| `remove_track {trackId, deleteClips?}`                       | Refuses a track that still has clips (`TRACK_NOT_EMPTY`) unless `deleteClips`; never removes the last track (`TRACK_LAST`) or a locked one.     |
| `reorder_track {trackId, index}`                             | Sets the final position. Tracks are drawn in list order, so later tracks draw on top.                                                           |
| `set_track_state {trackId, locked?, solo?}`                  | Lock and solo. Stored only while true, so a v1 project is untouched. Rename, mute and hide stay in `set_track`.                                 |
| `duplicate_clip {clipId, start?, trackId?}`                  | Copy with a new id, default right after the original.                                                                                           |
| `ripple_delete_clip {clipId}`                                | Removes the clip and moves later clips on its track earlier.                                                                                    |
| `close_gap {trackId, at?}`                                   | Removes the empty span containing `at` (including a gap before the first clip), or packs every later clip when `at` is omitted.                 |
| `move_clips {clipIds, offset, trackOffset?}`                 | Moves several clips together, keeping relative timing; kind and overlap rules still apply.                                                      |
| `paste_clips {clips, start, trackId?}`                       | Inserts copies of clip data with new ids, earliest at `start`. Clip data is validated with the real clip schema (`PASTE_INVALID`).              |
| `slip_clip {clipId, by}`                                     | Shifts the source in-point; timing unchanged. Rejected (never clamped) outside the asset, speed-aware.                                          |
| `slide_clip {clipId, start}`                                 | Moves a clip and trims the touching neighbours (previous tail, next head). Needs a neighbour (`NO_NEIGHBOUR`).                                  |
| `roll_edit {leftClipId, rightClipId, at}`                    | Moves the cut between two touching clips on one track (`NOT_ADJACENT`).                                                                         |
| `add_adjustment_layer {trackId?, start, duration, opacity?}` | Adds an `adjustment` clip on a video track (a free one, or a new one); a move/paste onto an audio or title track is rejected with `TRACK_KIND`. |
| `remove_silences {clipId, spans, ripple?}`                   | Cuts timeline spans out of one media clip as one history entry, closing the gaps on its track unless `ripple` is false. See _Silence removal_.  |
| `set_master_audio {normalize?, limiter?}`                    | Project-wide loudness target and limiter ceiling, applied to the exported mix. See _Master audio_.                                              |

Locked tracks: `finishEdit` in `shared/editor.ts` compares the document before and after
every edit (batch members included) and throws `VIDEO_EDITOR_TRACK_LOCKED` when a clip on
a locked track was added, changed, moved on or off, or removed. Every operation, including
ones other streams add later, is covered without per-operation checks. Core operations that
detect an overlap or range problem first report that code instead.

Solo: `isTrackVisible` and `isTrackAudible` in `shared/features/track-utils.ts` are the one
rule (hidden never shows; while any track is soloed only soloed tracks show and sound; a
muted track is silent even when soloed). The composition engine uses them for the preview
and the render-based export. The offline audio mix and any new render path must call the
same helpers.

Panel: the track header has eye, mute, solo, lock and a menu button (add video/audio/title
track, add adjustment layer, move up/down, close all gaps, paste, remove). Right-click a
clip for duplicate, ripple delete, split, copy, cut, paste and delete; right-click empty
lane space for paste here and close gap. Ctrl/Cmd-click toggles and Shift-click selects a
range of clips on one track; `selectedClipIds` in the UI state holds the selection and
`selectedClipId` stays the primary clip. Copy/cut keep clip data in `clipboard`; paste
lands at the playhead on the focused track. The read-only RPC `list_video_clips` filters clips by
track, kind and time range for agents.

Adjustment layers are drawn: the draw stage snapshots everything composited beneath a
layer, applies its filters and pixel effects and writes the copy back with the layer's
opacity as strength (see `client/render/draw.ts`).

### Deferred: nested sequences (compound clips)

Not implemented. A clean version needs changes in files owned by other streams, so it is
recorded here instead of half shipped.

- Data model: a `compound` clip kind (overlay base fields, on a video track) holding
  `sequence: { tracks: VideoTrack[], clips: VideoClip[] }` with times relative to the
  compound clip, `group_clips {clipIds}` to build it and `ungroup_clip {clipId}` to undo it.
  Media still points at the project's `assets`.
- Render recursion: the composition engine would render the nested clips at
  `frameTime - clip.start` (through speed) onto a scratch canvas with the same stages, then
  draw that canvas as one layer with the compound clip's own transform, filters and blend.
  Audio would route the nested chains through one gain node. Both are in `composition.ts`,
  `render/draw.ts` and `audio/graph.ts`.
- Limits: depth 1 (no compound inside a compound), at most 100 nested clips, nested clips
  count against the 500-clip limit, and nested clips must end inside the compound's length.
- What else must learn about it: `forget_asset` and `validateAssetLink` (scan nested clips),
  the locked-track guard (nested tracks), the overlap validator (per nested track),
  `projectDuration`, export, and the clip-copy code in `clip-ops.ts` (deep copy keeps ids
  inside the sequence stable). Without these a nested clip could point at a deleted asset or
  escape a locked track.

## Reframe a project

`reframe_project {ratio, fit}` moves a whole project to another shape in one undo step. `ratio` is
one of 16:9, 9:16, 1:1, 4:5, 4:3 or 21:9; the canvas keeps its longer side (scaled down, with even
sides, if that would pass the 7680x4320 limit). `fit` (`contain` or `cover`) is set on every media
clip, replacing an earlier fit including `stretch`. Positions are canvas fractions, so titles, shapes and
picture-in-picture clips keep their relative place; nothing is cropped in the data, so reframing back
restores the picture. The Project tab has a "Reframe project" section that sends the same operation. Not done: smart crop that follows a subject, and checking that titles still fit the new shape. The idea of ratio plus fit for the whole project
comes from OpenMotion's reframe-canvas (Apache-2.0); no code is taken from it.

## Transform, filters, colour, blend, mask and chroma key

Original code (see `NOTICE.md`); stream C1. Every value is optional in the project and stored only
when it differs from the default. `get_video_capabilities` publishes the enums and ranges and
`get_video_clip` returns a `visual` object with the resolved values.

- **Transform, crop, fit**: `set_clip_transform` (x/y as canvas fractions from the centre, scale about an
  anchor, rotation, flips), `set_clip_crop`, `set_clip_fit` (contain, cover, stretch), `flip_clip`,
  `apply_pip_preset` (nine picture-in-picture slots) and `reset_clip_transform`. Media, title and shape
  clips take a transform (titles and shapes are drawn as a full-canvas layer, so they move as a whole and
  `anchorX/anchorY` are canvas fractions for them); adjustment layers do not.
- **Filters and looks**: brightness, contrast, saturation, hue, blur, grayscale, sepia and invert are CSS
  canvas filters; vignette (a radial gradient), grain and sharpen are per-pixel effects. 31 named looks
  (`shared/looks.ts`, listed by `list_video_looks`) fill the filter and colour fields through
  `apply_clip_look` with an intensity; the numbers stay editable.
- **Colour**: temperature, tint, exposure, highlights, shadows, lift/gamma/gain wheels, editable curves
  (monotone cubic, up to 16 points per channel), eight HSL bands, built-in LUTs and `.cube` import. The
  tone chain is per-channel lookup tables (so highlights and shadows are channel curves, not a luminance
  mask). An imported 3D LUT is parsed (up to 65 points), resampled to at most 17 points per side, quantised
  to 8 bits and stored in the project (about 20 KB) so exports and other machines match; 1D tables are
  rejected.
- **Blend modes**: all 17 (`normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`, `color-dodge`,
  `color-burn`, `hard-light`, `soft-light`, `difference`, `exclusion`, `hue`, `saturation`, `color`,
  `luminosity`, `add`) map to canvas compositing operations. If an engine's canvas does not keep the
  operation (checked at run time) the draw stage blends per pixel instead (`client/render/pixels.ts`).
- **Mask and chroma key**: rectangle, rounded and ellipse masks with feather, rotation and invert;
  chroma key (colour, similarity, smoothness, spill suppression, BT.601 chroma distance) on media clips.
- **Adjustment layers** (clips of kind `adjustment`, created by the track/clip operations): their filters,
  colour, mask, opacity (as strength) and blend mode apply to everything drawn beneath them on lower tracks.
- **Panel**: Transform, Color and Effects inspector tabs (sliders with number fields, reset buttons; one
  operation, so one undo step, per drag), an Effects tool with look cards and search, and on-canvas
  handles (move, corner scale, round rotate handle, snapping to the canvas centre and edges, arrow-key
  nudging) that write one `set_clip_transform` on release. The picture updates when the edit lands; only
  the handle box follows the pointer while dragging. A title's handle box is an estimate of the text
  layout.
- **Cost**: pixel effects read and write the clip's layer once per frame (consecutive effects share one
  read and one write). At 1920x1080 expect roughly 10-40 ms per frame for a grade, more with an HSL band,
  a LUT, mask or sharpen on top; this is an estimate, not a measurement, so heavy grades may not hold
  real-time playback on slow machines. Layers scaled far beyond the canvas are processed at no more than
  twice the canvas size.

## Keyframes, transitions, speed and reverse

Owned by the animation stream (`shared/features/{keyframes,easing,transition,speed}.ts`,
`client/render/{keyframes,transition,speed}.ts`, the Animate and Speed inspector tabs and the
Transitions tool).

**Keyframes.** Operations `set_keyframe`, `remove_keyframe`, `move_keyframe`,
`set_clip_keyframes`. The animatable properties are the single list `ANIMATABLE_PROPERTIES`
(opacity, `transform.*`, `filters.*`, colour scalars, `volume`, `audio.pan`; ranges are also
published as `animate.<property>` in `get_video_capabilities`). Keyframe times are seconds from
the clip start on the timeline, so speed, trim from the end and move never change them;
keyframes past the clip end are kept and ignored. A keyframe's easing shapes the segment that
starts at it. 37 easing names: linear, the CSS `ease-*` keywords, `hold`, `steps`, `bezier`
(CSS-style control points, solved numerically) and in/out/in-out for quad, cubic, quart,
quint, sine, expo, circ, back, elastic and bounce (`shared/features/easing.ts`). A split adds a
boundary keyframe on each side so values are continuous at the cut; for a non-linear easing on
the cut segment the curve shape is compressed into the shorter piece (the end values are
exact). The render stage writes `state.animated[path]` and folds animated opacity into alpha;
other stages read it with `animated(state, "transform.x", base)`. Audio code can call
`animatedPropertyValue(clip, "volume", clipTime)`.

**Transitions.** 19 types (`TRANSITION_TYPES`: fade/crossfade, dissolve, wipe and slide and
push in four directions, zoom in/out, iris, dip to black/white). Operations `add_transition`,
`update_transition`, `remove_transition`. Model, chosen to need no core change (clips never
overlap and the same-track overlap rule is untouched): a transition belongs to one clip edge.
`in` runs over the first seconds of a clip, `out` over the last. A transition between two
touching clips is stored as the incoming clip's `in`. While it plays the outgoing clip keeps
being drawn past its end underneath, from spare source media after its out point (its
"handle"; before its in-point for a reversed clip; images, titles and shapes have no limit), so
it starts at the cut and lasts `duration`. `add_transition`/`update_transition` reject a
duration that exceeds the clip, the other edge or the outgoing clip's handle
(`VIDEO_EDITOR_TRANSITION_HANDLE`); if the previous clip is trimmed later the renderer holds
its last available frame. The default duration (0.5 s) shrinks to fit. A split leaves a plain
cut. Titles and shapes only take the opacity part of a transition. When the outgoing clip plays
a different moment of the same asset than the incoming one, the engine opens a second silent
media element (`<asset>#tail`); a split clip shares the one element.

**Speed and reverse.** `set_clip_speed` (0.1x to 10x, the range already in the schema; browsers
accept far more but media elements mute sound outside about 0.25x to 4x, so audio is best
effort there; inspector presets stop at 8x) and `set_clip_reverse`. By default the clip keeps
its footage and its timeline length changes (`keep: "source"`); `keep: "duration"` keeps the
length and uses more or less footage. The one time map is `clipSourceTime` in
`shared/features/speed.ts`: forward `inPoint + t * speed`, reversed `inPoint + span - t * speed`.
Preview and export use it for seeking and `playbackRate` (with `preservesPitch`);
`clipPlaybackRate(clip)` is the helper for the audio graph. Reverse cannot use native playback:
the engine pauses the element and seeks it on every frame, so reversed clips are slower, may
stutter on long or large sources, and are silent (audio clips cannot be reversed). Splitting a
reversed clip swaps the source ranges of the halves so the picture stays continuous. Keyframes
and transitions are timeline-relative and do not stretch when the speed changes. Speed ramps
are not implemented.

Not done: dragging a transition from the panel onto a timeline cut (the panel applies it to
the selected clip's start, end or next cut), timeline markers for transitions and keyframes,
and any acceptance on real video files in an installed host (see the browser tests for what is
verified with images).

## Audio

Per media clip: volume 0 to 200% (real gain, not the media element's capped volume), linear
fade-in and fade-out, pan, five-band EQ (100 Hz low shelf, 400 Hz, 1 kHz, 3.2 kHz, 8 kHz high
shelf), compressor with makeup gain, reverb (synthetic impulse response, no assets), delay with
feedback, and ducking. Agents use `set_clip` (volume, mute), `set_clip_fade` and
`set_clip_audio`; ranges are in `get_video_capabilities` (`audio.*`). The inspector's Audio tab
has sliders with typed values, the EQ band sliders, per-section reset and "Reset all audio".
Timeline audio and video clips draw a waveform decoded lazily at 8 kHz (bounded cache; assets
over 96 MiB or 20 minutes are skipped).

Each clip's chain is described as plain data first (`client/audio/graph.ts` `planClipAudio`)
and then wired: gain, fade, pan, EQ, compressor, reverb, delay, duck. The preview wires it
onto a Web Audio graph per media element (created at first playback; without Web Audio it
falls back to element volume capped at 100%). Export renders the whole timeline in an
`OfflineAudioContext` from the same plans, including speed, reverse, solo and mute, and plays
the mixed buffer into the recorder; if decoding or `OfflineAudioContext` is unavailable, or the
mix would need over 1.5 GiB, it falls back to real-time capture and the export notice says so
(fades, ducking and gain above 100% are not applied in that fallback).

Limits worth knowing:

- Ducking follows where the voice clips are on the timeline, not how loud they are. A quiet
  stretch inside a voice clip still ducks, a voice fade-in does not soften the dip, and a
  video clip with no audio track still counts as a voice. Ducking is a gain dip (default 60%)
  with attack and release, bridged across gaps shorter than attack plus release.
- Offline speed changes pitch (a resampling playback rate); the preview keeps pitch. Reversed
  clips are silent in the preview (a media element cannot play backwards) but audible in the
  export.
- Loud sums clip unless the project's master limiter is on (see _Master audio_). The offline
  export starts its audio with the picture loop, so expect tens of milliseconds of offset.
- Fade lengths are clamped to the clip at playback time after a trim; a split keeps the
  fade-in on the left half and the fade-out on the right half.

## Master audio: loudness and limiter

`set_master_audio {normalize?, limiter?}` (`shared/features/master-audio.ts`, document field
`masterAudio`, one history entry per change). `normalize {targetLufs | target}` measures the
integrated loudness of the exported mix (ITU-R BS.1770 K-weighting, 400 ms blocks, -70 LUFS
absolute and -10 LU relative gates, written from the public filter definition in
`client/audio/master.ts`) and applies one gain to reach the target (-36 to -6 LUFS; `broadcast`
-23, `podcast` -16, `streaming` -14). The gain is capped at +24 dB, silence is left alone, and with
the limiter off it is held back so no sample passes full scale. `limiter {ceilingDb}` (-12 to 0,
default -1) is a look-ahead sample-peak limiter (5 ms look-ahead, 100 ms release). `null` turns a
section off; an omitted section is unchanged; a repeated identical value adds no history step.

Where it runs: on the finished offline mix inside `renderOfflineMix`, so the WebM path, the MP4
path and the real-time recorder path (which plays that buffer) all get it. The export notice
reports the measured and applied loudness ("-7.1 LUFS to -16.0 LUFS (-8.9 dB, target -16 LUFS)").
Not applied: in the real-time capture fallback (no offline mix; the notice says so), and in the
preview, which carries only an approximate limiter (a Web Audio compressor at the ceiling,
without look-ahead) and no normalisation, because the preview has no whole-mix measurement. The
limiter is sample-peak, not true-peak, so inter-sample peaks can exceed the ceiling by a fraction
of a dB; the -1 dB default leaves room. Panel: Project tab, Master audio section.

## Scopes and beat markers

**Scopes** (Color tab, Scopes group). **Read this frame** takes the preview canvas as last drawn and shows a
luma histogram, red/green/blue histograms, a 32x16 luma waveform and numbers: luma min, max and mean, percent of
pixels crushed (luma <= 2) or clipped (>= 253) and the mean of each channel (`client/scopes/`, pure maths in
`compute.ts`). It measures the preview after every effect, not the source file, only updates on click (not
during playback) and is client-only: agents cannot read it. A canvas tainted by cross-origin media cannot be read
and the group says so. Not done: vectorscope, RGB parade columns, live update.

**Beats** (Audio tab, Beats section). **Find beats** decodes the clip's audio at 16 kHz and finds loud onsets
(a rise over the previous 50 ms against an adaptive local threshold, with a minimum gap), then **Add N markers**
drops `Beat n` markers through `add_marker`, 20 per batch (more than 20 beats take several undo steps). It
follows hits such as drums and claps; it does not estimate tempo or find the beat of music without clear
transients. Limited to clips the silence finder accepts (has audio, not reversed, not too large) and to the free
marker slots (500 total).

## Local auto-captions

The Captions tool's **Auto-captions** section turns a clip's speech into captions on this computer.
No audio is uploaded and nothing is downloaded without a click.

- **Model (optional, consented download).** Whisper tiny (English), 43 MB, from
  `huggingface.co/Xenova/whisper-tiny.en` at a pinned revision. The panel shows the size, the host and
  the licence (Apache-2.0) next to **Download model**; the RPC accepts only `consent: true`. The
  server downloads the seven files into the plugin data directory (`captions/<model>/<revision>/`),
  checks every file's size and SHA-256 before moving it into place, shows progress, can cancel
  (nothing half-written is kept) and resumes from the verified files after a failure.
  **Remove model** deletes it. The agent-visible `get_caption_status` reports the state; agents
  cannot download the model or start recognition.
- **Runtime (shipped, not downloaded).** `vendor/` holds the browser build of transformers.js and
  onnxruntime-web's CPU WebAssembly with their licences and provenance (see `NOTICE.md`; there is no npm
  dependency). The server hands these files to the panel in bounded chunks (`read_caption_asset`,
  from `host.pluginDirectory`, checked against `vendor/PROVENANCE.json`); an older host without
  `pluginDirectory` reports "update Amble". In the desktop app the panel instead loads the three runtime
  files from the app's own origin (`/addon-runtime/video-editor/`, served by the desktop
  `plugin-inventory/addon-runtime` feature from the installed add-on, only when they match
  `vendor/PROVENANCE.json`), because the app's content policy runs scripts only from there and
  never from `blob:` addresses. Elsewhere it loads them through object URLs and hands the
  WebAssembly over as bytes (`wasmBinary`), never as a `blob:` address to fetch. Either way a custom
  model cache serves the model, the runtime's remote host is a dead address, and it uses one thread
  (the page is not cross-origin isolated). Verified in Chrome and Edge: zero requests leave the page during load and
  recognition.
- **Recognition.** The clip's source audio is decoded at 16 kHz mono, cut into windows of at most 29 s
  at the quietest point near the end of each, recognised window by window (real progress; Cancel takes
  effect after the window in progress), and mapped to the timeline through the clip's start and speed.
  Silence markers are dropped, long stretches are split at words, and nothing overlaps. English only;
  accuracy is that of a tiny model (it can mishear names: the sample test heard "Amble" (the product's former name) as "Liar").
- **Review, then add.** The found captions are listed first; **Add N captions** applies them with
  `add_subtitle` (a batch past 200), one undo step, through the same handler as everything else.
  The project holds at most 2000 captions; the button is disabled with a reason when they would not fit.
- **States.** unsupported browser (no WebAssembly or audio decoding), host too old, runtime files
  missing or damaged, model missing, downloading, download failed (network, checksum), cancelled, model
  deleted while in use, clip not eligible (image, reversed, too long, too large), recognition failed.
  Each has a message and a next step; none adds anything to the project.
- **Not done:** other languages or model sizes, word-level timing, speaker labels, a `start`
  operation for agents, and acceptance in an installed Amble build. The loading path is tested under
  the packaged content policy (`packages/app/src/features/plugin-inventory/extensions/*-csp.browser.test.ts`),
  but recognition has not been run in an installed app. A desktop app too old to serve the runtime
  reports `VIDEO_EDITOR_CAPTION_RUNTIME_BLOCKED` ("update the Amble app").
- **Vendor files stay byte-exact.** The vendored names are identifiers: `transformers-lyre.js` keeps
  its name through the product rename. The formatter and line-ending conversion skip
  `extensions/*/vendor/`, and `server/vendor-runtime.test.ts` fails when any vendored file drifts
  from `vendor/PROVENANCE.json`.

## Silence removal (auto-cut)

Detection and editing are separate. **Detection** runs in the open panel, because it needs the
decoded audio: the Audio tab's Silence section decodes the selected clip's asset at 16 kHz and
`client/silence/detect.ts` finds quiet runs (10 ms RMS windows below a threshold, lasting at
least a minimum length, shrunk by a padding on each side that touches sound). It is an energy
threshold: room noise above the threshold counts as sound, so raise the level for a noisy room.
There is no voice-activity model. The found spans are listed for review (Cut / Keep per span,
click to seek) and nothing changes until you remove them.

**Editing** is `remove_silences {clipId, spans, ripple?}`, a core operation built from the
existing split and delete operations, so every rule they have applies (locked tracks, clip limit,
the split hooks that keep keyframes and fades continuous) and the result is one history entry.
Spans are absolute timeline seconds; they are clamped to the clip, merged, and snapped to the
clip edges so no piece shorter than 0.05 s remains. By default each gap is closed by moving later
clips on the same track earlier (`ripple: false` leaves gaps); other tracks are not touched. It
refuses a span wholly outside the clip, a backwards span, cuts that cover the whole clip, a
reversed clip, an image and a non-media clip. At most 200 spans per operation; the panel splits a
larger result into a batch, last span first. An agent that has no spans cannot detect silence
through `apply_video_edit`; it can use spans from a transcript or ask for the Silence section to
be run.

## Text, captions, shapes and SVG

Owned by the text stream (`shared/features/{text,shapes,subtitles}.ts`, the helpers
`text-animation.ts`, `svg.ts`, `subtitle-formats.ts`, `overlay-ops.ts`,
`client/render/{text,shapes,subtitles,text-layout,overlay-geometry}.ts`, the Text and Shape
inspector tabs and the Text, Graphics and Captions tools).

**Titles.** `add_styled_title` (text, start, duration, `preset?`, `style?`) and
`set_title_style` (`clipId`, `preset?`, `style?`) set font, weight, italic, align, line height,
letter spacing, outline, shadow, background box (opacity, padding, radius), max width, auto-fit,
uppercase and an in/out animation on top of the core title fields; an optional field set to
`null` resets to its default, and values equal to the default are not stored. Core `set_title`
now keeps these fields when it edits text, size, colour or position. Fonts are ids of safe
system stacks (`TEXT_FONTS`: sans, serif, mono, rounded, display, condensed, humanist,
geometric, slab, script); no font file is ever loaded and an unknown stored id renders as sans.
Nine templates (`TITLE_PRESETS`: heading, subtitle, lower-third, caption, hero, quote, outline,
badge, terminal). 20 animation presets plus none (`TEXT_ANIMATION_PRESETS`: fade, four slides,
pop, typewriter, word-by-word, bounce, blur-in, zoom-in/out, drop, elastic, spin-in, flip, wipe,
shake, tracking, skew-in) are pure `time -> frame` functions in `text-animation.ts`; the out
preset plays in reverse over the last `duration` seconds. Titles wrap, keep `
` line breaks
and look exactly as before when no style field is stored. Move, scale, rotate, filters and blend
modes come from the clip transform and the draw stage's layer, not from this stream.

**Captions.** Cues live on `document.subtitles` (absolute seconds, may overlap, up to 2000),
the caption look on `document.subtitleStyle` with optional per-cue `style`. Operations:
`add_subtitle` (a `cues` array, up to 200 per call, for agents filling captions from a
transcript), `update_subtitle`, `remove_subtitle`, `set_subtitle_style` (preset, patch, or for
chosen cues), `import_srt` (SRT or WebVTT, append or replace, time offset), `split_subtitle`,
`merge_subtitles`, `shift_subtitles`. Reading back is the read-only `export_video_subtitles`
RPC (srt or vtt). The parser strips tags, decodes entities, tolerates BOM, CRLF and CR, rounds
to milliseconds, keeps overlaps and skips bad blocks; the writers escape for WebVTT. Captions
are drawn by the frame stage after all clips, so preview and export both burn them in;
overlapping cues at one position stack. Speech recognition is separate (see _Local auto-captions_); an agent
or a person can also transcribe elsewhere and add the cues.

**Shapes, stickers and SVG.** `add_shape`, `add_svg`, `update_shape` on the `shape` clip kind
(title/overlay tracks): rectangle (corner radius gives rounded), ellipse, triangle, line,
arrow, star, polygon, speech-bubble, emoji sticker (system emoji drawn as text; 40 named
stickers or any emoji) and svg, with fill, stroke, stroke width, fill opacity, flips and shadow.

**SVG sanitiser policy** (`shared/features/svg.ts`). An SVG is parsed with a small tokenizer and
rebuilt from an allow-list; the rebuilt text is what is stored and drawn (as an image from a
data URL). Allowed elements: svg (root only), g, path, rect, circle, ellipse, line, polyline,
polygon, defs, linearGradient, radialGradient, stop, clipPath. Allowed attributes are
geometry, presentation (fill, stroke and friends, validated per attribute), transform, id and
viewBox; an inline `style` is converted to those attributes. Gradients and clip paths work
through same-document `url(#id)` only. Rejected outright (`VIDEO_EDITOR_SVG_UNSAFE`): script,
foreignObject, iframe, object, embed, image, link, meta, video, audio, animate*, set, DOCTYPE,
ENTITY, CDATA, processing instructions other than the xml prolog, `on*`attributes, any href
that is not a`#fragment`, and any value with `javascript:`, `data:`, `expression(`,
`@import`, `&`, a backslash or a `url()`that is not`url(#id)`. Dropped silently: title, desc,
metadata, style sheets, text, use, filters, nested svg, class, editor namespaces. Bounded:
200,000 input characters, 20,000 stored, 400 elements, depth 12, 40 attributes per element
(`VIDEO_EDITOR_SVG_TOO_LARGE`); malformed or unsupported values are `VIDEO_EDITOR_SVG_INVALID`.
Sanitising is idempotent and a document validator re-checks every stored SVG, so markup that
bypassed the operations is still rejected. Convert text to paths before importing.

## Media, projects, history and export

**Media bin.** Several files can be chosen at once or dropped onto the bin; they upload one at
a time with a visible queue (progress, per-file failure with a diagnostic code, a conflict with
an agent edit is retried once). Non-media files in a drop are skipped with a notice. Each
video and image gets a small PNG preview made in the panel (a video is sought to an early
frame) and stored beside the asset (`set_asset_thumbnail` / `get_asset_thumbnail`, not part of
the document, so no revision or history entry); assets imported before this existed get one
lazily, one at a time, and assets over 200 MiB are not downloaded just for a preview. Audio
shows a waveform icon. Rows show length, size and resolution badges, and the bin has search,
kind filter and sort. Bin rows are drag sources (`client/media/drag-payload.ts` defines
`ASSET_DRAG_MIME`, `dragPayload` and `parseDragPayload`); dropping on the timeline is the
timeline's job.

**Recording.** Screen (`getDisplayMedia`), webcam and microphone (`getUserMedia`) record with
`MediaRecorder` straight into the bin, with a timer, a level meter, Stop and Discard.
Sources the browser lacks are not shown; permission and device errors map to
`VIDEO_EDITOR_RECORD_DENIED` / `_UNAVAILABLE` / `_EMPTY` / `_FAILED` with an explanation.
`MediaRecorder` writes WebM without a duration, so the header is patched with the measured
length (`client/media/webm-duration.ts`); if the layout is not one it can patch safely the
file is imported unchanged and its length is the measured one.

**Several video projects per workspace.** A workspace used to have one project; it still does
by default. That project is the first video project, id `main`, in the same file as before.
`list_video_projects`, `create_video_project` (optionally from a template),
`open_video_project`, `rename_video_project` and `delete_video_project` (panel only) manage
more; the active one is stored per workspace in a small index file next to the projects, and
is created only when a second project is. Every existing RPC acts on the active project, or on
the one named by the optional `videoProjectId` in its input. The panel follows the active
project but pins every write to the project of the snapshot on screen, so an edit cannot land
in a different project if an agent switches. Deleting needs a confirmation, refuses the last
project and a project with an active export, and removes that project's media files.

**Project packages.** Export writes a STORE-only ZIP (hand-written, `shared/zip.ts`) with
`project.json` and one `media/<assetId>/<name>` entry per available asset, at most 1 GiB and
400 entries. Import reads it through slices, validates the central directory and every local
header, rejects unsafe paths (zip slip), duplicates, symlinks, encryption, compression, ZIP64,
overlapping entries, oversize and a wrong CRC-32 (`VIDEO_EDITOR_PACKAGE_*`), migrates a v1
document, uploads the media into a new project through the normal chunked import (new asset
ids), then `import_video_document` maps the old ids to the new ones. Assets with no bytes in
the package come in as "missing, relink". An import never changes the open project.

**Templates.** Seven original starters (intro title, lower third, slideshow skeleton,
vertical short, square promo, outro card, countdown) are canvas settings plus core title
operations, applied as one undoable batch: `list_video_templates`, `apply_template`, or
`create_video_project` with `templateId`.

**History.** `get_video_history` lists the retained steps (50 at most) with label, actor and
time and says how many are applied; `jump_video_history {expectedRevision, steps}` undoes or
redoes several at once in one atomic write (`VIDEO_EDITOR_HISTORY_RANGE` if there are fewer).
The History panel in the top bar uses them; Undo, Redo, agent edits and jumps share one list.

**Export.** The Export dialog offers presets (match project, YouTube 1080p and 4K,
Shorts/Reels/TikTok 9:16, Instagram square, Web 720p, quick draft), width, height, frame rate,
video and audio bitrate, and the document's in/out range. Formats are offered only if
`MediaRecorder.isTypeSupported` says the browser can write them (an unsupported MP4 is shown
disabled with the reason); a project that does not match the output shape is fitted with bars,
not stretched. `start_video_export` takes the same optional fields (`preset`, `width` and
`height` together, `fps`, `videoBitrate`, `audioBitrate`, `range {in, out}`); the server
validates them (`VIDEO_EDITOR_EXPORT_OPTIONS`, `VIDEO_EDITOR_EXPORT_RANGE`, output capped at
4K pixels and 1 GiB) and stores them on the job, so a restart or "Export again" reproduces the
same render. A request with none of them behaves exactly as before. There is no GIF export:
nothing in the browser encoder path writes one.

**Range-limited export.** `range {in, out}` (seconds on the timeline) is validated against the
project (`VIDEO_EDITOR_EXPORT_RANGE`: out past the end, shorter than 0.1 s, negative), stored on
the job, and rendered by both paths: only that span is drawn, the output starts at 0:00 and the
audio window (`renderOfflineMix` `range`) matches. The dialog turns the toggle on by default when
the document has an in/out range and shortens its size and time estimate to the range.
`get_video_capabilities` lists `exportOptions`, `exportPresets` and `export.rangeSeconds`.

**Fast path (WebM and MP4).** When the capability probe passes, the file is rendered frame by
frame, faster than real time, with WebCodecs `VideoEncoder`/`AudioEncoder` and one of our own
muxers. No dependency, codec binary or FFmpeg is involved: the browser's own encoders do the work.

- **WebM**: VP9 or VP8 video, Opus audio (from the offline mix), written by
  `client/export/webm-muxer.ts` (Info with Duration, Tracks, Clusters, Cues, so the file seeks).
- **MP4**: H.264 video (High profile level 4.0, 5.1 for 4K, then Main and Baseline if the
  encoder refuses) and AAC-LC audio, written by `client/export/mp4-muxer.ts`: a fast-start file
  (`ftyp`, `moov`, then `mdat` with the tracks interleaved in one-second chunks), written from
  ISO/IEC 14496-12 and 14496-14. The encoder's own `avcC` and AudioSpecificConfig go into the
  sample entries unchanged. If the browser has no AAC encoder the MP4 carries Opus audio and the
  export notice says some older players cannot play that. MP4 is offered in the dialog whenever
  the fast H.264 probe passes, even if the browser's `MediaRecorder` cannot write MP4.
- Fallback: if the probe fails, or anything fails before the file is complete (no `avcC`,
  encoder error, video that arrives out of presentation order such as B-frames, which the MP4
  muxer refuses), the export uses `MediaRecorder` and says so in the notice. If the recorder
  cannot write the format either, the job fails with `VIDEO_EDITOR_EXPORT_FORMAT`.
- Not done: edit lists (AAC's encoder delay of about 21 ms is not hidden), MP4 files over 4 GiB,
  hardware-specific tuning. Whether H.264 and AAC exist is a property of the browser running the
  open editor, so `start_video_export` cannot know it in advance; an unsupported format fails the
  job instead.

## Timeline interaction, shortcuts, markers and range

- **Ruler and zoom.** Timecode ticks adapt to the zoom (`client/timeline/scale.ts`): minutes
  to seconds to frame labels, never closer than 84 px. The playhead is draggable and a press
  or drag anywhere on the ruler scrubs. Zoom with the slider (logarithmic, fit to frame
  level), the zoom buttons, `+`/`-`/`\` or Ctrl/Cmd + wheel (a trackpad pinch arrives the
  same way) around the pointer. The lanes scroll in both directions; the ruler and the track
  header column are sticky. Fit has no scrollbar. Playback and keyboard steps scroll the
  playhead into view.
- **Direct manipulation.** Drag a clip body to move it (across compatible tracks, never onto
  a locked one) and drag the edge handles to trim. While dragging, the live copy follows the
  pointer, the origin stays as a dashed outline, a guide line shows the snap point and a
  timecode pill shows where it lands; red means the operation would be rejected. Release
  commits **one** operation: `move_clip`, `trim_clip`, or a single `batch` of `trim_clip` +
  `move_clip` for the start edge (so undo is one step). A drop on a neighbour slides to the
  nearest free gap, a trim stops at the neighbour and at the end of the source media (speed
  is honoured through the source span). Escape or a pointer cancel abandons the gesture.
  Shift/Ctrl/Cmd presses build a multi-selection and never start a drag. A press on a locked
  track selects but does not drag. Keyboard fallbacks: Alt+arrows nudge the selected clip,
  Q/W trim to the playhead, and the inspector's numeric fields remain.
- **Snapping** (toggle `N` or the toolbar): clip edges on every track, the playhead,
  markers, the in/out points, time zero, and the ruler's labelled ticks as a fallback. The
  radius is 8 px, so it feels the same at every zoom.
- **Markers and in/out range** (`shared/features/markers.ts`): operations `add_marker`,
  `update_marker`, `remove_marker`, `set_range`, `clear_range`; codes
  `VIDEO_EDITOR_MARKER_NOT_FOUND`, `VIDEO_EDITOR_MARKER_LIMIT`, `VIDEO_EDITOR_RANGE_INVALID`.
  Flags and the range band are drawn on the ruler; drag a flag or a range handle to edit
  it. With "Loop" on, preview playback loops the range (`use-range-loop.ts`). The range limits
  export too: the Export dialog's "Only the in/out range" toggle (on by default when a range
  exists) and `start_video_export`'s `range {in, out}` render just that span, with output
  timestamps starting at zero and the audio mix cut to the same window. See _Export_.
- **Pointer approach.** Raw DOM pointer events through `client/dom.ts`: React Native Web
  forwards `onPointerDown` to the element, and the move/up half listens on `window`
  (`trackPointerDrag`). That gives pointer ids, Escape cancel, multi-touch isolation and
  `touch-action: none` on the handles, which PanResponder does not; the editor is web-only
  (`browserWindow()`), so no native gesture path is needed.
- **Keyboard** (`client/shortcuts.ts`; the `?` overlay is generated from the same registry):
  Space play/pause, K pause, L play, J pause and back 1 s (reverse playback is not
  supported), Left/Right one frame (Shift: 1 s), Up/Down previous/next edit, Home/End,
  S split at the playhead (selected clip, else every unlocked clip under it), Q/W trim
  start/end to the playhead, Delete/Backspace remove, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or
  +Y redo, N snap, M marker (toggles at the playhead), I/O in/out, Alt+X clear range,
  Shift+L loop, `+`/`-` zoom, `\` fit, Alt+arrows nudge, `?` list, Esc closes it. Keys are
  ignored while a text field, select or slider has focus, while an IME is composing, and
  (for Space) while another button has focus; only the editor's own keys are swallowed.
  They are active only when the editor holds focus or the pointer is over it.
- Not done: auto-scroll while dragging at the viewport edge, dragging several selected clips
  together, snapping to other tracks' keyframes.

## Editor UI (desktop and web layouts)

Status (2026-11-03): done for the desktop/web shell, toolbar, shared inspector controls and
dialogs, checked at
about 1600px and 1100px, in light and dark. Smaller sizes are described below.

| Upstream element                                                                           | Here                                                                       | State                                                                                                              |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Palette tokens (bg, bg-1/2/3, accent-soft, track-bg, stage-bg)                             | `editorTokens()` in `client/theme.ts`, derived from the host `PluginTheme` | Done                                                                                                               |
| Metrics (topbar, inspector width, track header/height, workspace padding)                  | `LAYOUT` in `client/theme.ts`                                              | Done (upstream's defaults; panels are not drag-resizable, they shrink)                                             |
| Top bar: centred project title, accent Export                                              | `client/layout/topbar.tsx`                                                 | Done; no "Manual / AI editing" toggle or project switcher dropdown (no equivalent)                                 |
| Narrow global action rail (projects, history, undo, redo, refresh)                         | `client/layout/action-rail.tsx`                                            | Done (glyph icons, not upstream's icon set)                                                                        |
| Tool tabs inside the media card with a large panel heading                                 | `ToolCard` in `client/layout/rail.tsx`                                     | Done                                                                                                               |
| Rounded bordered panel cards with shadow, 10px gutters                                     | `styles.card`, `client/layout/shell.tsx`                                   | Done                                                                                                               |
| Stage and transport                                                                        | `client/layout/preview.tsx`                                                | Done; upstream's extra player chips (aspect, zoom, fit, loop, volume) are not ported, we have no matching controls |
| Soft-accent pills for tabs, chips, toggled buttons                                         | `client/ui.tsx`, `client/inspector/visual-controls.tsx`                    | Done                                                                                                               |
| Ghost icon buttons in the timeline toolbar                                                 | `client/timeline/toolbar.tsx`                                              | Done; "Add track" is in the track menu, not the toolbar                                                            |
| Inspector sections as inset panels, larger toggles                                         | `Group`/`Toggle` in `client/inspector/visual-controls.tsx`                 | Done for the shared controls; individual tabs that draw their own boxes are unchanged                              |
| Export, Projects, History, shortcut dialogs                                                | their own files, larger radius and shadow                                  | Done                                                                                                               |
| Drag-resizable panels, theme toggle, keyframe/audio-mixer side panels, search modal, tours | none                                                                       | Not ported; not faked                                                                                              |

Retention map: no capability moved out of reach. Projects, History, Undo, Redo and Refresh moved
from the top bar to the action rail on wide layouts (they stay in the top bar when compact);
Export stays in the top bar; tools, inspector, player transport, jobs list and the whole
timeline keep their locations. Projects/History (rail) and Export (top bar) can now be open at
once. Things we have that upstream does not (Projects/templates panel, history jump list,
export jobs card, shortcut help) were kept.

## Screen sizes and phones

The editor chooses its arrangement from the panel's own measured size (`client/layout/mode.ts`),
not the window's, so a phone held sideways and a desktop split pane both work. One CSS grid holds
every panel and only its tracks change, so a resize or rotation keeps search text, form drafts,
selection and scroll.

| Panel size         | Arrangement                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| At least 960 x 600 | Tool panel, player and inspector above the timeline, with the action rail.                      |
| At least 520 wide  | Player above the timeline; a Tools / Inspector / Exports dock beside them, which can be hidden. |
| Narrower           | One column: player, dock, timeline.                                                             |

- A touch phone held upright is asked to turn sideways. The prompt covers the editor without
  unmounting it, and **Continue upright** uses the one-column arrangement (for rotation lock).
  The editor does not try to lock orientation: browsers allow that only in full screen, and iOS
  Safari not at all.
- With a finger as the primary pointer, buttons, track controls, trim handles, canvas handles and
  sliders are larger, and a long press on a clip or lane opens the menu that right-click opens.
- Dragging an asset from the media bin onto the timeline is mouse only; **Add to timeline** is the
  touch route.

## Limits

- Editing UI requires the Electron desktop app or browser web app. Native phone
  clients show a read-only availability message; the project remains in the host store.
- Local import is bounded to 512 MiB per file, 100 assets and 2 GiB total project
  media. Workspace import uses the existing gateway's 16 MiB read limit.
- Export is faster than real time through WebCodecs (WebM or MP4) when the browser passes the
  probe, else real-time `MediaRecorder` encoding (see Media, projects, history and export). WebM
  is the broad path; MP4 needs an H.264 encoder (and AAC, or it carries Opus). Export audio is mixed offline (see Audio below), so it no longer
  depends on media-element capture; the old capture is only the fallback, and it is
  best-effort because it depends on the browser and codec. Preview and export use the same
  composition renderer, but an export that starts before all media is ready fails and
  records a bounded error.
- The renderer is canvas-based and covers media tracks, ordering, opacity, trimming,
  muting and titles. It is not a full colour-grading or transition suite, and audio is a
  per-clip chain with no buses, sends or master effects. Rendering runs as an ordered list of stages (`client/render/`) and audio
  as an ordered chain (`client/audio/`); the stages for transforms, filters, colour,
  blending, transitions, shapes and subtitles are implemented (see the sections above); the
  audio stages are implemented.
- No installed Electron, paired-client, physical-device or codec matrix acceptance is
  claimed by this source drop. See the implementation record for the actual checks.

## Working on the extension in parallel

[`PARALLEL-WORK.md`](PARALLEL-WORK.md) lists the extension points (feature registry,
action aggregators, render stages, inspector tabs, tools) and which files each work
stream owns, so several people or agents can add features without editing the same
files.

## Storage and authority

The plugin writes only under its host-provided `dataDirectory`:

```text
projects/<workspace>.json
media/assets/<asset>/<name>
media/exports/<job>/<name>
media/.uploads/<upload>.part
```

Project documents are scoped by both project and workspace IDs. A previous project
file is retained beside the current file and used only when the current document
cannot be parsed; the corrupt file is quarantined instead of overwritten. Every handler refreshes
the selected workspace and rejects foreign/archived scope. Media reads are limited to
assets or completed exports belonging to the same project document. No arbitrary
filesystem path is accepted from an agent.

The panel uses the existing plugin RPC owner boundary. The extension does not widen
Developer or app-only access, does not create credentials, and does not require a
per-extension MCP server.

## Packaging

- Own package (`package.json`), manifest (`amble-plugin.json`, Amble `>=0.1.9 <0.3.0`),
  icon, `OVERVIEW.md`, `NOTICE.md` and an Apache-2.0 `LICENSE`. Nothing here is published; the
  catalogue lists it as source-only until package acceptance is complete.
- No runtime dependencies. The media engine is the viewing client's own canvas,
  media elements and `MediaRecorder`, behind `client/media.ts` and `client/composition.ts`.
  Any future engine would be added here only, after its own
  license review. Do not add FFmpeg core/WASM or any GPL/LGPL-uncertain runtime (the desktop
  editor's two approved exceptions are listed under _Copyleft components_ in `NOTICE.md`).
- `demo/README.md` is a documented placeholder: no screenshots exist because the
  extension has not run end to end on an installed host.
- The Extensions catalogue entry lives in the Extensions feature's `built-catalog.json`
  (listing is not installation). The catalogue's package icon copy
  `assets/video-editor.png` must be an exact copy of `assets/icon.png`.

## Sharing (not implemented)

Owner-chosen, watch-only sharing of an edited video through the existing Share app flow
is designed but not built; it needs host-side changes outside this package. See
the design and release gates.
Extension agent tools stay owner-only. Nothing in this extension creates a URL or
invitation.
