import type { VideoClip } from "../../shared/editor";
import type { EditorApi } from "../state";
import {
  copyClips,
  planCloseGap,
  planDelete,
  planDuplicate,
  planPaste,
  planRippleDelete,
  planSplit,
  type Plan,
} from "./clipboard";
import { liveSelection } from "./selection";

// Clip verbs for the selection (stream B). The context menu and the toolbar call these, and
// the keyboard shortcut table (client/shortcuts.ts) can bind the same functions: Ctrl+C
// `copySelection`, Ctrl+X `cutSelection`, Ctrl+V `pasteAtPlayhead`, Ctrl+D
// `duplicateSelection`, Shift+Delete `rippleDeleteSelection`. Each applies one operation or
// says in `notice`/`error` why nothing happened.

export function selectedClips(api: EditorApi): VideoClip[] {
  const { selectedClipId, selectedClipIds } = api.store.get();
  return liveSelection(api.document, { selectedClipId, selectedClipIds });
}

function run(api: EditorApi, plan: Plan): boolean {
  if (plan.ok) {
    api.apply(plan.operation);
    return true;
  }
  if (plan.code) api.store.set({ error: plan.code, notice: null });
  else api.store.set({ notice: plan.reason, error: null });
  return false;
}

export function copySelection(api: EditorApi): void {
  const clips = selectedClips(api);
  if (clips.length === 0) {
    api.store.set({ notice: "Select a clip to copy.", error: null });
    return;
  }
  api.store.set({
    clipboard: copyClips(clips),
    notice: clips.length === 1 ? "Copied 1 clip." : `Copied ${clips.length} clips.`,
    error: null,
  });
}

/** Copies the selection, then deletes it. Nothing is lost when the delete is refused. */
export function cutSelection(api: EditorApi): void {
  const clips = selectedClips(api);
  const plan = planDelete(api.document, clips);
  if (!plan.ok) {
    run(api, plan);
    return;
  }
  api.store.set({ clipboard: copyClips(clips) });
  run(api, plan);
}

/** Pastes at the playhead (or `time`) on the focused track (or `trackId`). */
export function pasteAtPlayhead(
  api: EditorApi,
  options: { trackId?: string; time?: number } = {},
): void {
  const { clipboard, playhead, focusedTrackId } = api.store.get();
  run(
    api,
    planPaste(api.document, clipboard, {
      playhead: options.time ?? playhead,
      focusedTrackId,
      ...(options.trackId !== undefined ? { trackId: options.trackId } : {}),
    }),
  );
}

export function duplicateSelection(api: EditorApi): void {
  run(api, planDuplicate(api.document, selectedClips(api)));
}

export function deleteSelection(api: EditorApi): void {
  run(api, planDelete(api.document, selectedClips(api)));
}

export function rippleDeleteSelection(api: EditorApi): void {
  run(api, planRippleDelete(api.document, selectedClips(api)));
}

export function splitSelection(api: EditorApi): void {
  run(api, planSplit(api.document, selectedClips(api), api.store.get().playhead));
}

/** Closes the gap at `time` on a track, or every gap on it when `time` is null. */
export function closeGaps(api: EditorApi, trackId: string, time: number | null): void {
  run(api, planCloseGap(api.document, trackId, time));
}
