# Test inheritance from OpenReel

Source: `Augani/openreel-video` at `367d7e90b61b5181f9861b852bb8b9d7a7d2954a` (MIT, Copyright
(c) 2024-2026 Augustus Otu and Contributors; see `LICENSE-openreel` and `NOTICE.md`). That commit
has 479 test files. Amble's engine, document model, undo/redo, RPCs and agent tools are original
code (see `NOTICE.md`), so only tests of **behaviour Amble also has** were ported, re-written
against Amble's API. Each ported file starts with a header naming its upstream file. Nothing
upstream was imported, and a failing ported expectation was never weakened: where Amble behaves
differently on purpose, the test asserts Amble's behaviour and says why in a comment.

All ported tests passed against the unmodified engine; they found no bug.

## Inherited (10 files, 97 tests)

| Upstream test | Amble test | Tests | Notes |
| --- | --- | --- | --- |
| `core/src/animation/easing-functions.test.ts` | `shared/features/easing.openreel.test.ts` | 8 | Amble names curves in kebab case; `ease-in` etc. are CSS cubic-beziers, not quad aliases (asserted as such). |
| `core/src/animation/evaluate-keyframes.test.ts` | `shared/features/easing.openreel.test.ts` | (above) | `evaluateKeyframes` takes `{t, value, easing}` frames. |
| `core/src/audio/clip-fade-envelope.test.ts` | `client/audio/curve.openreel.test.ts` | 5 | `fadeCurve` + `sliceCurve`; Amble keeps timeline seconds, upstream is range relative. |
| `core/src/audio/clip-volume-automation.test.ts` | `client/audio/curve.openreel.test.ts` | (above) | Volume automation is a keyframe track in Amble. |
| `core/src/video/speed-engine.test.ts` | `shared/features/speed.openreel.test.ts` | 13 | Stateless `clipSourceTime` / `sourceSpan`; clip `duration` is timeline length. Speed range is 0.1x to 10x (upstream 20x). |
| `core/src/video/canvas-fit.test.ts` | `client/render/clip-geometry.openreel.test.ts` | 7 (with snapping) | `layoutMedia`; "cover" crops the source instead of enlarging it. |
| `apps/web/.../preview/canvas-snapping.test.ts` | `client/render/clip-geometry.openreel.test.ts` | (above) | `snapBox` snaps to canvas centre and edges in pixels. |
| `core/src/text/subtitle-engine.test.ts` (parse half) | `shared/features/subtitle-formats.openreel.test.ts` | 4 | `parseSubtitles`; cues are `{start, end, text}`, errors are a `skipped` count. |
| `apps/web/.../timeline/utils.test.ts` (waveform bars) | `client/audio/peaks.openreel.test.ts` | 6 | `barsForRange`; returns `[]` (not zeros) with no peaks. |
| `core/src/timeline/clip-manager.test.ts`, `project-duration.test.ts`, `timeline-placement.test.ts` | `shared/editor.openreel.test.ts` | 31 | add / move / trim / split / remove, locked tracks, overlap, project duration; operations throw `VIDEO_EDITOR_*` codes. |
| `core/src/video/transition-engine.test.ts` (validation, windows, adjacency) | `shared/features/transition.openreel.test.ts` | 12 | Amble transitions sit on a clip edge; upstream centres them on the cut. |
| `core/src/text/text-animation-presets.test.ts` | `shared/features/text-animation.openreel.test.ts` | 8 | Shared entrances (drop, elastic) and the settle / stagger contracts. |
| `apps/web/.../quick-edit.test.ts` | `client/timeline/edit-plan.openreel.test.ts` | 3 | `planSplit` needs 50 ms on both sides (`MIN_SPLIT_SIDE`), not one frame. |

## Skipped, with reason

| Upstream area (test files) | Why |
| --- | --- |
| Clip-manager cases for snap-to-grid, "zero duration clip", "very long clip", mixed media kinds on one track (parts of `clip-manager.test.ts`) | Amble has no manager-level grid (snapping is `client/timeline/snap.ts`, already tested), validates durations in the schema, and tracks are typed (video / audio / title). |
| `timeline/timeline-items.test.ts`, `timeline/nested-sequence-engine.test.ts`, `timeline-placement` auto-created rows | Universal tracks, nested sequences and auto-stacked rows are not Amble concepts. |
| `video/color-grading-defaults.test.ts`, `color-grading-engine`, `video-effects-engine*`, `mask-engine`, `canvas2d-fallback-renderer`, `webgpu-renderer-lifecycle`, `video-engine*` | OpenReel's GPU/canvas renderers and colour wheels / curves objects; Amble renders with its own stages (covered by `client/render/*.test.ts`, `shared/color-math.test.ts`). |
| `core/src/motion/**` (72 files, shaders, importers), `core/src/creation/**`, `core/src/graphics`, `core/src/ai/**` | After-effects style motion graphics, 3D creation and person segmentation: no Amble counterpart. |
| `core/src/multicam/**` (11) and `video/multicam-engine` | Multicam editing is not in Amble. |
| `core/src/audio/audio-effect*.test.ts`, `noise-reduction`, `realtime-audio-graph`, `transition-audio-fades` | Built on upstream's Web Audio engine classes; Amble's graph is tested in `client/audio/graph.test.ts`. |
| `core/src/export/**`, `core/src/media/**`, `core/src/device/**`, `core/src/storage/**` | Upstream's WebCodecs / FFmpeg / IndexedDB pipeline and device profiling. Amble's export (muxers, fast path, range) and storage have their own tests. |
| `core/src/actions/**`, `core/src/capabilities`, `packages/agent/**`, `agent-runner`, `creation-*`, `fxpkg`, `image-core` | Upstream's LLM tool registry and agent loop. Amble's agent actions are tested in `shared/actions.test.ts`, `server/*actions*.test.ts` and `shared/capabilities.test.ts`. |
| `core/src/text/audio-text-sync`, `title-engine*` | Upstream title renderer internals. |
| `apps/web/**` React component, hook, bridge and store tests (about 120) | React DOM UI; Amble's UI is React Native primitives. Pure helper tests were ported where a counterpart exists (see above). `editing-frame-rate`, `preview-resolution` and `visible-repeat-range` have no counterpart (Amble's playhead stepping is `client/timeline/commands.ts`). |
| `apps/desktop/**`, `apps/cloud/**`, `apps/studio/**`, `apps/image/**` | Electron shell, cloud marketplace, effect studio, image editor: not part of this add-on. |
