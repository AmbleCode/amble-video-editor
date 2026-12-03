import type { EditorDocument, VideoClip } from "../../shared/editor";

// The multi-select model (stream B). Pure functions over plain data so they test in node.
// `selectedClipId` is the primary clip (inspector, single-clip commands); `selectedClipIds`
// holds the whole selection. Either field may be written on its own by other code, so every
// reader goes through `currentSelection`, which reconciles them.

export interface SelectionState {
  selectedClipId: string | null;
  selectedClipIds: readonly string[];
}

export type SelectionMode = "replace" | "toggle" | "range";

export interface PointerModifiers {
  shift: boolean;
  /** Ctrl, or Cmd on macOS. */
  toggle: boolean;
}

export function modeFor(modifiers: PointerModifiers): SelectionMode {
  if (modifiers.toggle) return "toggle";
  if (modifiers.shift) return "range";
  return "replace";
}

/** The selected ids, primary first. A primary id missing from the list stands alone. */
export function currentSelection(state: SelectionState): string[] {
  const { selectedClipId, selectedClipIds } = state;
  if (selectedClipId === null) return [];
  if (!selectedClipIds.includes(selectedClipId)) return [selectedClipId];
  return [selectedClipId, ...selectedClipIds.filter((id) => id !== selectedClipId)];
}

/** Selected ids that still exist in the document, in timeline order (track, then start). */
export function liveSelection(document: EditorDocument, state: SelectionState): VideoClip[] {
  const ids = new Set(currentSelection(state));
  const trackOrder = new Map(document.tracks.map((track, index) => [track.id, index]));
  return document.clips
    .filter((clip) => ids.has(clip.id))
    .sort(
      (left, right) =>
        (trackOrder.get(left.trackId) ?? 0) - (trackOrder.get(right.trackId) ?? 0) ||
        left.start - right.start,
    );
}

function result(ids: string[], primary: string | null): SelectionState {
  return { selectedClipId: primary, selectedClipIds: ids };
}

/**
 * The selection after clicking `clipId`.
 * - replace: just that clip.
 * - toggle (Ctrl/Cmd): add or remove it.
 * - range (Shift): every clip on the same track between the primary clip and it, inclusive;
 *   falls back to adding it when the primary clip is on another track.
 */
export function selectClip(
  document: EditorDocument,
  state: SelectionState,
  clipId: string | null,
  mode: SelectionMode,
): SelectionState {
  if (clipId === null) return result([], null);
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) return result([], null);
  const existing = liveSelection(document, state).map((candidate) => candidate.id);
  if (mode === "replace") return result([clipId], clipId);
  if (mode === "toggle") {
    if (existing.includes(clipId)) {
      const rest = existing.filter((id) => id !== clipId);
      const primary =
        state.selectedClipId === clipId ? (rest.at(-1) ?? null) : state.selectedClipId;
      return result(rest, primary && rest.includes(primary) ? primary : (rest.at(-1) ?? null));
    }
    return result([...existing, clipId], clipId);
  }
  const anchor = document.clips.find((candidate) => candidate.id === state.selectedClipId);
  if (!anchor || anchor.trackId !== clip.trackId) {
    return result(existing.includes(clipId) ? existing : [...existing, clipId], clipId);
  }
  const low = Math.min(anchor.start, clip.start);
  const high = Math.max(anchor.start, clip.start);
  const between = document.clips
    .filter(
      (candidate) =>
        candidate.trackId === clip.trackId &&
        candidate.start >= low - 1e-6 &&
        candidate.start <= high + 1e-6,
    )
    .map((candidate) => candidate.id);
  const merged = [...new Set([...existing, ...between])];
  return result(merged, clipId);
}

/** Selects several clips at once (marquee, select all on a track). The last becomes primary. */
export function selectMany(ids: readonly string[]): SelectionState {
  const unique = [...new Set(ids)];
  return result(unique, unique.at(-1) ?? null);
}

/** Drops ids that no longer exist, so a deleted clip never lingers in the selection. */
export function pruneSelection(document: EditorDocument, state: SelectionState): SelectionState {
  const live = liveSelection(document, state).map((clip) => clip.id);
  const primary =
    state.selectedClipId && live.includes(state.selectedClipId)
      ? state.selectedClipId
      : (live.at(-1) ?? null);
  return result(live, primary);
}
