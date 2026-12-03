import {
  VIDEO_EDITOR_MAX_DURATION,
  applyEditorOperation,
  type EditorDocument,
  type EditorOperation,
  type SingleEditorOperation,
  type VideoAsset,
  type VideoClip,
  type VideoTrack,
} from "../../shared/editor";
import { roundTime } from "../../shared/features/common";
import { errorCode } from "../format";
import { snapEdges, type SnapPoint } from "./snap";

// Turns a pointer or keyboard gesture into one editor operation. Everything here is pure:
// the drag hook feeds it the proposed time and track, and it answers with where the clip
// may actually land (snapped, kept off its neighbours, kept inside its media) plus the
// single operation to commit on release (edit-plan.test.ts).

const EPSILON = 1e-6;
/** Core treats edges closer than this as touching (`assertNoOverlap`). */
const TOUCH = 0.001;
export const MIN_SPLIT_SIDE = 0.05;

export interface SnapOptions {
  points: readonly SnapPoint[];
  /** Seconds. */
  threshold: number;
  /** Ruler spacing in seconds, 0 to turn the grid off. */
  grid?: number;
}

/** The shortest clip a drag may produce: one frame, never under 50 ms. */
export function minClipSeconds(fps: number): number {
  return Math.max(0.05, 1 / Math.max(1, fps));
}

export function isTrackLocked(document: Pick<EditorDocument, "tracks">, trackId: string): boolean {
  return document.tracks.find((track) => track.id === trackId)?.locked === true;
}

function clipSpeed(clip: VideoClip): number {
  return clip.kind === "media" ? (clip.speed ?? 1) : 1;
}

function assetOf(
  document: Pick<EditorDocument, "assets">,
  clip: VideoClip,
): VideoAsset | undefined {
  return clip.kind === "media"
    ? document.assets.find((asset) => asset.id === clip.assetId)
    : undefined;
}

/** Seconds of source media a media clip can still play from `inPoint`, or `null` if unbounded. */
function sourceLimit(document: Pick<EditorDocument, "assets">, clip: VideoClip): number | null {
  const asset = assetOf(document, clip);
  if (!asset || asset.kind === "image" || asset.duration === null) return null;
  return asset.duration;
}

/** Mirrors core's track rules so the ghost shows a refusal before the operation does. */
export function trackAccepts(
  document: Pick<EditorDocument, "assets">,
  clip: VideoClip,
  track: VideoTrack,
): boolean {
  if (clip.kind === "title" || clip.kind === "shape") return track.kind === "title";
  if (clip.kind === "adjustment") return track.kind === "video";
  const asset = assetOf(document, clip);
  if (!asset) return false;
  if (track.kind === "video") return asset.kind === "video" || asset.kind === "image";
  if (track.kind === "audio") return asset.kind === "audio";
  return false;
}

interface Block {
  start: number;
  end: number;
}

function blocksOnTrack(
  document: Pick<EditorDocument, "clips">,
  trackId: string,
  exceptId: string,
): Block[] {
  return document.clips
    .filter((clip) => clip.trackId === trackId && clip.id !== exceptId)
    .map((clip) => ({ start: clip.start, end: clip.start + clip.duration }))
    .sort((a, b) => a.start - b.start);
}

/**
 * The start closest to `desired` where a clip of `duration` fits between `blocks` (and
 * inside the project length). `null` means there is no room at all.
 */
export function fitInGap(
  blocks: readonly Block[],
  duration: number,
  desired: number,
): number | null {
  const gaps: Block[] = [];
  let cursor = 0;
  for (const block of blocks) {
    if (block.start - cursor >= duration - TOUCH) gaps.push({ start: cursor, end: block.start });
    cursor = Math.max(cursor, block.end);
  }
  gaps.push({ start: cursor, end: VIDEO_EDITOR_MAX_DURATION });
  let best: number | null = null;
  for (const gap of gaps) {
    const high = gap.end - duration;
    if (high < gap.start - TOUCH) continue;
    const candidate = Math.min(Math.max(desired, gap.start), Math.max(gap.start, high));
    if (best === null || Math.abs(candidate - desired) < Math.abs(best - desired)) best = candidate;
  }
  return best;
}

/** Applies the operation to a copy of the document and reports the code it would be rejected with. */
export function previewRejection(
  document: EditorDocument,
  operation: EditorOperation,
): string | null {
  try {
    applyEditorOperation(document, operation, {
      now: document.updatedAt,
      actor: "manual",
      id: () => "preview",
    });
    return null;
  } catch (error) {
    return errorCode(error);
  }
}

export interface MovePlan {
  start: number;
  trackId: string;
  /** The snap point the clip landed on, for the guide line. */
  snap: SnapPoint | null;
  /** Why the requested track was not used, if it was not. */
  refusedTrack: "locked" | "kind" | null;
  /** `null` when the clip ends up where it began. */
  operation: SingleEditorOperation | null;
  /** A core rejection code the operation would hit, or `null`. */
  rejection: string | null;
}

/**
 * Where a dragged clip lands. `desiredTrackId` falls back to the clip's own track when the
 * track is locked or cannot hold the clip. The clip is snapped by either edge, then slid to
 * the nearest free gap, so a drop never overlaps a neighbour.
 */
export function planMove(
  document: EditorDocument,
  clipId: string,
  input: { start: number; trackId?: string; snap?: SnapOptions | null },
): MovePlan | null {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) return null;
  let trackId = clip.trackId;
  let refusedTrack: MovePlan["refusedTrack"] = null;
  const target = input.trackId
    ? document.tracks.find((track) => track.id === input.trackId)
    : undefined;
  if (target && target.id !== clip.trackId) {
    if (target.locked) refusedTrack = "locked";
    else if (!trackAccepts(document, clip, target)) refusedTrack = "kind";
    else trackId = target.id;
  }
  let start = Math.max(0, input.start);
  let snap: SnapPoint | null = null;
  if (input.snap) {
    const hit = snapEdges(
      [start, start + clip.duration],
      input.snap.points,
      input.snap.threshold,
      input.snap.grid,
    );
    if (hit) {
      start = Math.max(0, start + hit.delta);
      snap = hit.point;
    }
  }
  const fitted = fitInGap(blocksOnTrack(document, trackId, clip.id), clip.duration, start);
  if (fitted === null) {
    trackId = clip.trackId;
    start = clip.start;
    snap = null;
  } else {
    if (Math.abs(fitted - start) > EPSILON) snap = null;
    start = fitted;
  }
  start = roundTime(Math.min(start, VIDEO_EDITOR_MAX_DURATION - clip.duration));
  const unchanged = trackId === clip.trackId && Math.abs(start - clip.start) < EPSILON;
  const operation: SingleEditorOperation | null = unchanged
    ? null
    : {
        type: "move_clip",
        clipId,
        start,
        ...(trackId !== clip.trackId ? { trackId } : {}),
      };
  return {
    start: unchanged ? clip.start : start,
    trackId,
    snap,
    refusedTrack,
    operation,
    rejection: operation ? previewRejection(document, operation) : null,
  };
}

export interface TrimPlan {
  start: number;
  duration: number;
  inPoint: number;
  snap: SnapPoint | null;
  operation: EditorOperation | null;
  rejection: string | null;
}

/**
 * Where a trimmed edge lands. `time` is the proposed timeline time of the dragged edge. The
 * edge is snapped, then clamped by the neighbouring clip, the length of the source media and
 * a one-frame minimum. Trimming the start keeps the clip's end fixed (the in-point moves by
 * the source span, so a sped-up clip still trims what the eye sees), and is expressed as a
 * batch of trim_clip and move_clip so the whole gesture is one undo step.
 */
export function planTrim(
  document: EditorDocument,
  clipId: string,
  edge: "start" | "end",
  time: number,
  snapOptions?: SnapOptions | null,
): TrimPlan | null {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) return null;
  const speed = clipSpeed(clip);
  const minimum = minClipSeconds(document.fps);
  const end = clip.start + clip.duration;
  const siblings = blocksOnTrack(document, clip.trackId, clip.id);
  const previousEnd = Math.max(
    0,
    ...siblings.filter((block) => block.end <= clip.start + TOUCH).map((b) => b.end),
  );
  const nextStart = Math.min(
    VIDEO_EDITOR_MAX_DURATION,
    ...siblings.filter((block) => block.start >= end - TOUCH).map((block) => block.start),
  );
  const limit = sourceLimit(document, clip);
  let snap: SnapPoint | null = null;
  let proposed = time;
  if (snapOptions) {
    const hit = snapEdges([proposed], snapOptions.points, snapOptions.threshold, snapOptions.grid);
    if (hit) {
      proposed += hit.delta;
      snap = hit.point;
    }
  }
  if (edge === "end") {
    const sourceEnd = limit === null ? Infinity : clip.start + (limit - clip.inPoint) / speed;
    const maximum = Math.min(nextStart, sourceEnd);
    const clamped = Math.min(
      Math.max(proposed, clip.start + minimum),
      Math.max(maximum, clip.start + minimum),
    );
    if (Math.abs(clamped - proposed) > EPSILON) snap = null;
    const duration = roundTime(clamped - clip.start);
    const changed = Math.abs(duration - clip.duration) > EPSILON;
    const operation: SingleEditorOperation | null = changed
      ? { type: "trim_clip", clipId, inPoint: clip.inPoint, duration }
      : null;
    return {
      start: clip.start,
      duration: changed ? duration : clip.duration,
      inPoint: clip.inPoint,
      snap,
      operation,
      rejection: operation ? previewRejection(document, operation) : null,
    };
  }
  const earliest = Math.max(
    previousEnd,
    clip.kind === "media" ? clip.start - clip.inPoint / speed : 0,
  );
  const latest = end - minimum;
  const clamped = Math.min(Math.max(proposed, earliest), Math.max(latest, earliest));
  if (Math.abs(clamped - proposed) > EPSILON) snap = null;
  const start = roundTime(clamped);
  const delta = start - clip.start;
  if (Math.abs(delta) < EPSILON) {
    return {
      start: clip.start,
      duration: clip.duration,
      inPoint: clip.inPoint,
      snap,
      operation: null,
      rejection: null,
    };
  }
  const duration = roundTime(end - start);
  const inPoint = clip.kind === "media" ? roundTime(Math.max(0, clip.inPoint + delta * speed)) : 0;
  const trim: SingleEditorOperation = { type: "trim_clip", clipId, inPoint, duration };
  const move: SingleEditorOperation = { type: "move_clip", clipId, start };
  // Shrinking trims first (the clip stays inside its old span); growing moves first.
  const operation: EditorOperation = {
    type: "batch",
    operations: delta > 0 ? [trim, move] : [move, trim],
  };
  return {
    start,
    duration,
    inPoint,
    snap,
    operation,
    rejection: previewRejection(document, operation),
  };
}

/** Q and W: trim an edge inward to the playhead. No-op unless the playhead is inside the clip. */
export function planTrimToTime(
  document: EditorDocument,
  clipId: string,
  edge: "start" | "end",
  time: number,
): TrimPlan | null {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip || isTrackLocked(document, clip.trackId)) return null;
  const minimum = minClipSeconds(document.fps);
  if (
    time <= clip.start + minimum - EPSILON ||
    time >= clip.start + clip.duration - minimum + EPSILON
  ) {
    return null;
  }
  return planTrim(document, clipId, edge, time, null);
}

/** Moves a clip by `delta` seconds with no snapping (the keyboard nudge). */
export function planNudge(
  document: EditorDocument,
  clipId: string,
  delta: number,
): MovePlan | null {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip || isTrackLocked(document, clip.trackId)) return null;
  return planMove(document, clipId, { start: clip.start + delta, snap: null });
}

/**
 * S: split the selected clip at the playhead; if it is not under the playhead, split every
 * unlocked clip that is. A split that would leave a sliver is skipped, and a selected clip on
 * a locked track is never split.
 */
export function planSplit(
  document: EditorDocument,
  playhead: number,
  selectedClipId: string | null,
): EditorOperation | null {
  const under = (clip: VideoClip) =>
    playhead - clip.start >= MIN_SPLIT_SIDE &&
    clip.start + clip.duration - playhead >= MIN_SPLIT_SIDE;
  const splittable = (clip: VideoClip) => under(clip) && !isTrackLocked(document, clip.trackId);
  const selected = selectedClipId
    ? document.clips.find((clip) => clip.id === selectedClipId)
    : undefined;
  // A selected clip under the playhead is the only target, even if its track is locked
  // (then nothing is split rather than something the user did not point at).
  const targets =
    selected && under(selected)
      ? splittable(selected)
        ? [selected]
        : []
      : document.clips.filter(splittable);
  if (targets.length === 0) return null;
  const at = roundTime(playhead);
  const operations = targets
    .slice(0, 20)
    .map((clip): SingleEditorOperation => ({ type: "split_clip", clipId: clip.id, at }));
  const [only] = operations;
  return operations.length === 1 && only ? only : { type: "batch", operations };
}
