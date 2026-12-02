import type { EditorDocument, VideoClip, VideoTrack } from "../editor";
import { VIDEO_EDITOR_MAX_CLIPS, VIDEO_EDITOR_MAX_DURATION } from "../limits";
import { fail, roundTime } from "./common";

// Stream E: helpers shared by the operations that place title and shape clips. They mirror
// the rules core `add_title` applies (title track, bounded time, no overlap, clip limit)
// without importing the private helpers in editor.ts.

export interface OverlayPlacement {
  trackId?: string | undefined;
  start: number;
  duration: number;
}

/** Validates placement of a new overlay clip and returns the track and rounded times. */
export function placeOverlay(
  document: EditorDocument,
  placement: OverlayPlacement,
  id: string,
): { track: VideoTrack; start: number; duration: number } {
  const track = placement.trackId
    ? document.tracks.find((candidate) => candidate.id === placement.trackId)
    : document.tracks.find((candidate) => candidate.kind === "title");
  if (!track) fail("VIDEO_EDITOR_TRACK_NOT_FOUND");
  if (track.kind !== "title") fail("VIDEO_EDITOR_TRACK_KIND");
  const start = roundTime(placement.start);
  const duration = roundTime(placement.duration);
  if (duration < 0.02 || start + duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
  if (document.clips.length >= VIDEO_EDITOR_MAX_CLIPS) fail("VIDEO_EDITOR_CLIP_LIMIT");
  const end = start + duration;
  for (const clip of document.clips) {
    if (clip.id === id || clip.trackId !== track.id) continue;
    if (start < clip.start + clip.duration - 0.001 && end > clip.start + 0.001) {
      fail("VIDEO_EDITOR_OVERLAP");
    }
  }
  return { track, start, duration };
}

export function replaceClip(document: EditorDocument, next: VideoClip): EditorDocument {
  return {
    ...document,
    clips: document.clips.map((clip) => (clip.id === next.id ? next : clip)),
  };
}

export function findClip(document: EditorDocument, clipId: string): VideoClip {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) fail("VIDEO_EDITOR_CLIP_NOT_FOUND");
  return clip;
}

/** Stable structural equality for small JSON values (key order independent). */
export function sameJson(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right);
}

function canonical(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(",")}}`;
}
