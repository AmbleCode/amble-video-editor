import {
  markerAt,
  rangeWithIn,
  rangeWithOut,
  resolveWorkRange,
} from "../../shared/features/markers";
import type { EditorApi } from "../state";
import { collectSnapPoints } from "./snap";
import { planNudge, planSplit, planTrimToTime, isTrackLocked } from "./edit-plan";
import { effectivePps, fitPps, stepZoom } from "./scale";

// The timeline's verbs, shared by the toolbar buttons and the keyboard shortcuts so both
// do exactly the same thing (commands.test.ts). Each takes the `EditorApi` and either
// applies one operation or explains in `notice` why nothing happened.

function explain(api: EditorApi, notice: string): void {
  api.store.set({ notice, error: null });
}

function frame(api: EditorApi): number {
  return 1 / Math.max(1, api.document.fps);
}

export function splitAtPlayhead(api: EditorApi): void {
  const { playhead, selectedClipId } = api.store.get();
  const operation = planSplit(api.document, playhead, selectedClipId);
  if (!operation) {
    explain(api, "Move the playhead inside a clip on an unlocked track to split it.");
    return;
  }
  api.apply(operation);
}

export function trimToPlayhead(api: EditorApi, edge: "start" | "end"): void {
  const clip = api.clip;
  if (!clip) {
    explain(api, "Select a clip to trim.");
    return;
  }
  if (isTrackLocked(api.document, clip.trackId)) {
    explain(api, "That track is locked.");
    return;
  }
  const plan = planTrimToTime(api.document, clip.id, edge, api.store.get().playhead);
  if (!plan?.operation) {
    explain(api, "Move the playhead inside the selected clip to trim it there.");
    return;
  }
  api.apply(plan.operation);
}

export function deleteSelected(api: EditorApi): void {
  const clip = api.clip;
  if (!clip) return;
  if (isTrackLocked(api.document, clip.trackId)) {
    explain(api, "That track is locked.");
    return;
  }
  api.apply({ type: "remove_clip", clipId: clip.id });
}

/** Moves the selected clip by `delta` seconds (the keyboard fallback for dragging). */
export function nudgeSelected(api: EditorApi, delta: number): void {
  const clip = api.clip;
  if (!clip) return;
  const plan = planNudge(api.document, clip.id, delta);
  if (!plan) {
    explain(api, "That track is locked.");
    return;
  }
  if (plan.operation) api.apply(plan.operation);
}

/** Adds a marker at the playhead, or removes the one that is already there. */
export function toggleMarker(api: EditorApi): void {
  const { playhead } = api.store.get();
  const existing = markerAt(api.document, playhead, frame(api) / 2);
  if (existing) api.apply({ type: "remove_marker", markerId: existing.id });
  else api.apply({ type: "add_marker", time: playhead });
}

export function setRangeIn(api: EditorApi): void {
  const range = rangeWithIn(resolveWorkRange(api.document), api.store.get().playhead, api.duration);
  if (!range) {
    explain(api, "Move the playhead before the end of the project to set an in point.");
    return;
  }
  api.apply({ type: "set_range", in: range.in, out: range.out });
}

export function setRangeOut(api: EditorApi): void {
  const range = rangeWithOut(resolveWorkRange(api.document), api.store.get().playhead);
  if (!range) {
    explain(api, "Move the playhead after the start of the project to set an out point.");
    return;
  }
  api.apply({ type: "set_range", in: range.in, out: range.out });
}

export function clearRange(api: EditorApi): void {
  if (api.document.range) api.apply({ type: "clear_range" });
}

export function toggleSnap(api: EditorApi): void {
  api.store.set((state) => ({ timelineSnap: !state.timelineSnap }));
}

export function toggleLoop(api: EditorApi): void {
  api.store.set((state) => ({ timelineLoop: !state.timelineLoop }));
}

export function toggleShortcuts(api: EditorApi, open?: boolean): void {
  api.store.set((state) => ({ shortcutsOpen: open ?? !state.shortcutsOpen }));
}

/** Steps the playhead by `frames` frames (negative goes back). */
export function stepFrames(api: EditorApi, frames: number): void {
  api.seek(api.store.get().playhead + frames * frame(api));
}

export function stepSeconds(api: EditorApi, seconds: number): void {
  api.seek(api.store.get().playhead + seconds);
}

/** Jumps to the previous or next clip edge or marker. */
export function jumpToEdit(api: EditorApi, direction: 1 | -1): void {
  const { playhead } = api.store.get();
  const points = collectSnapPoints(api.document, { playhead, excludeClipIds: [] })
    .filter((point) => point.kind === "clip" || point.kind === "marker" || point.kind === "origin")
    .map((point) => point.time);
  const eps = frame(api) / 2;
  const candidates = points.filter((time) =>
    direction > 0 ? time > playhead + eps : time < playhead - eps,
  );
  if (candidates.length === 0) {
    api.seek(direction > 0 ? api.duration : 0);
    return;
  }
  api.seek(direction > 0 ? Math.min(...candidates) : Math.max(...candidates));
}

// ----------------------------------------------------------------------------- zoom

/** One zoom step in or out. Zooming out to the fit scale stores `null` (= fit). */
export function zoomBy(api: EditorApi, direction: 1 | -1): void {
  const { timelineViewport, timelineZoom } = api.store.get();
  const fit = fitPps(timelineViewport, api.duration);
  const current = effectivePps(timelineZoom, timelineViewport, api.duration);
  api.store.set({ timelineZoom: stepZoom(current, fit, direction) });
}

export function zoomToFit(api: EditorApi): void {
  api.store.set({ timelineZoom: null });
}
