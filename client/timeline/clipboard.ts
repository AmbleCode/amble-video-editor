import type {
  EditorDocument,
  EditorOperation,
  SingleEditorOperation,
  VideoClip,
  VideoTrack,
} from "../../shared/editor";

// Clipboard and multi-clip planning (stream B). Pure functions: they read the document and
// return the operation to apply (or a reason it cannot run), so the menus, toolbar buttons
// and keyboard shortcuts share one behaviour and node tests cover it.

/** A batch holds at most this many operations (shared/editor.ts). */
export const BATCH_LIMIT = 20;

export type Plan =
  | { ok: true; operation: EditorOperation }
  | { ok: false; reason: string; code?: string };

const refuse = (reason: string, code?: string): Plan =>
  code ? { ok: false, reason, code } : { ok: false, reason };

function trackOf(document: EditorDocument, trackId: string): VideoTrack | undefined {
  return document.tracks.find((track) => track.id === trackId);
}

export function isLocked(document: EditorDocument, trackId: string): boolean {
  return trackOf(document, trackId)?.locked === true;
}

/** Deep copies of the clips, earliest first, for the clipboard. */
export function copyClips(clips: readonly VideoClip[]): VideoClip[] {
  return [...clips]
    .sort((left, right) => left.start - right.start)
    .map((clip) => JSON.parse(JSON.stringify(clip)) as VideoClip);
}

/** Whether a clip of this kind can sit on that track (the same rules core enforces). */
export function trackAccepts(
  document: EditorDocument,
  track: VideoTrack,
  clip: VideoClip,
): boolean {
  if (clip.kind === "title" || clip.kind === "shape") return track.kind === "title";
  if (clip.kind === "adjustment") return track.kind === "video";
  const asset = document.assets.find((candidate) => candidate.id === clip.assetId);
  if (!asset) return false;
  if (track.kind === "video") return asset.kind === "video" || asset.kind === "image";
  if (track.kind === "audio") return asset.kind === "audio";
  return false;
}

function batch(operations: SingleEditorOperation[]): Plan {
  if (operations.length === 0) return refuse("Nothing to do.");
  if (operations.length > BATCH_LIMIT)
    return refuse(
      `Select at most ${BATCH_LIMIT} clips for this action.`,
      "VIDEO_EDITOR_SELECTION_LIMIT",
    );
  const [only] = operations;
  return {
    ok: true,
    operation: operations.length === 1 && only ? only : { type: "batch", operations },
  };
}

function lockedRefusal(): Plan {
  return refuse("That track is locked.", "VIDEO_EDITOR_TRACK_LOCKED");
}

export function planDelete(document: EditorDocument, clips: readonly VideoClip[]): Plan {
  if (clips.length === 0) return refuse("Select a clip first.");
  if (clips.some((clip) => isLocked(document, clip.trackId))) return lockedRefusal();
  return batch(clips.map((clip) => ({ type: "remove_clip", clipId: clip.id })));
}

/** Ripple deletes later clips first so each shift lands on already-correct positions. */
export function planRippleDelete(document: EditorDocument, clips: readonly VideoClip[]): Plan {
  if (clips.length === 0) return refuse("Select a clip first.");
  if (clips.some((clip) => isLocked(document, clip.trackId))) return lockedRefusal();
  const ordered = [...clips].sort((left, right) => right.start - left.start);
  return batch(ordered.map((clip) => ({ type: "ripple_delete_clip", clipId: clip.id })));
}

/** Splits every selected clip the playhead is inside. */
export function planSplit(
  document: EditorDocument,
  clips: readonly VideoClip[],
  playhead: number,
): Plan {
  const hit = clips.filter(
    (clip) => playhead > clip.start + 0.05 && playhead < clip.start + clip.duration - 0.05,
  );
  if (hit.length === 0) return refuse("Move the playhead inside a selected clip to split it.");
  if (hit.some((clip) => isLocked(document, clip.trackId))) return lockedRefusal();
  return batch(hit.map((clip) => ({ type: "split_clip", clipId: clip.id, at: playhead })));
}

/** One duplicate for a single clip; a block pasted after the selection for several. */
export function planDuplicate(document: EditorDocument, clips: readonly VideoClip[]): Plan {
  if (clips.length === 0) return refuse("Select a clip first.");
  if (clips.some((clip) => isLocked(document, clip.trackId))) return lockedRefusal();
  const [only] = clips;
  if (clips.length === 1 && only)
    return { ok: true, operation: { type: "duplicate_clip", clipId: only.id } };
  const end = Math.max(...clips.map((clip) => clip.start + clip.duration));
  return {
    ok: true,
    operation: {
      type: "paste_clips",
      clips: copyClips(clips) as unknown as Record<string, unknown>[],
      start: Math.round(end * 1000) / 1000,
    },
  };
}

/** The track a paste lands on: the focused one when it fits, else the clips' own track. */
export function pasteTarget(
  document: EditorDocument,
  clipboard: readonly VideoClip[],
  focusedTrackId: string | null,
): string | undefined {
  const sources = [...new Set(clipboard.map((clip) => clip.trackId))];
  if (sources.length !== 1) return undefined;
  const focused = focusedTrackId ? trackOf(document, focusedTrackId) : undefined;
  if (focused && clipboard.every((clip) => trackAccepts(document, focused, clip)))
    return focused.id;
  if (sources[0] && trackOf(document, sources[0])) return sources[0];
  return document.tracks.find((track) =>
    clipboard.every((clip) => trackAccepts(document, track, clip)),
  )?.id;
}

export function planPaste(
  document: EditorDocument,
  clipboard: readonly VideoClip[] | null,
  options: { playhead: number; focusedTrackId: string | null; trackId?: string },
): Plan {
  if (!clipboard || clipboard.length === 0) return refuse("Copy or cut a clip first.");
  const trackId = options.trackId ?? pasteTarget(document, clipboard, options.focusedTrackId);
  const sources = new Set(clipboard.map((clip) => clip.trackId));
  if (trackId === undefined && sources.size === 1)
    return refuse("There is no track that fits the copied clip.", "VIDEO_EDITOR_TRACK_KIND");
  if (trackId !== undefined && isLocked(document, trackId)) return lockedRefusal();
  if (trackId === undefined && [...sources].some((id) => isLocked(document, id)))
    return lockedRefusal();
  return {
    ok: true,
    operation: {
      type: "paste_clips",
      clips: clipboard as unknown as Record<string, unknown>[],
      start: Math.round(Math.max(0, options.playhead) * 1000) / 1000,
      ...(trackId !== undefined ? { trackId } : {}),
    },
  };
}

/** Moves the selection together; `trackOffset` shifts every clip by that many tracks. */
export function planMoveSelection(
  document: EditorDocument,
  clips: readonly VideoClip[],
  delta: { offset: number; trackOffset?: number },
): Plan {
  if (clips.length === 0) return refuse("Select a clip first.");
  if (clips.some((clip) => isLocked(document, clip.trackId))) return lockedRefusal();
  const [only] = clips;
  if (clips.length === 1 && only && !delta.trackOffset) {
    return {
      ok: true,
      operation: {
        type: "move_clip",
        clipId: only.id,
        start: Math.max(0, only.start + delta.offset),
      },
    };
  }
  return {
    ok: true,
    operation: {
      type: "move_clips",
      clipIds: clips.map((clip) => clip.id),
      offset: delta.offset,
      ...(delta.trackOffset ? { trackOffset: delta.trackOffset } : {}),
    },
  };
}

/** Close the gap at `time` on a track, or every gap when `time` is null. */
export function planCloseGap(document: EditorDocument, trackId: string, time: number | null): Plan {
  if (isLocked(document, trackId)) return lockedRefusal();
  return {
    ok: true,
    operation: { type: "close_gap", trackId, ...(time === null ? {} : { at: Math.max(0, time) }) },
  };
}
