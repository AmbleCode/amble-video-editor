import type { EditorDocument, VideoClip } from "../editor";
import { fail } from "./common";

// Small helpers shared by the visual features (transform, filters, colour, composite).
// Stream C1 owns this file. Reducers must return new objects, never mutate the input.

export function findClip(document: EditorDocument, clipId: string): VideoClip {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) fail("VIDEO_EDITOR_CLIP_NOT_FOUND");
  return clip;
}

export function replaceClip(document: EditorDocument, clip: VideoClip): EditorDocument {
  return {
    ...document,
    clips: document.clips.map((candidate) => (candidate.id === clip.id ? clip : candidate)),
  };
}

/** Structural equality for plain JSON values (key order does not matter). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!sameJson(left[key], right[key])) return false;
  }
  return true;
}

/**
 * Returns the clip with `key` set to `value`, or with the key removed when `value` equals
 * the neutral default (fields are stored only when they differ from the default).
 */
export function withField<K extends string>(
  clip: VideoClip,
  key: K,
  value: unknown,
  neutral: unknown,
): VideoClip {
  const next = { ...clip } as Record<string, unknown>;
  if (value === undefined || sameJson(value, neutral)) delete next[key];
  else next[key] = value;
  return next as unknown as VideoClip;
}

/** Drops keys whose value is undefined (patches built from optional operation fields). */
export function definedEntries<T extends Record<string, unknown>>(patch: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) out[key] = value;
  }
  return out as Partial<T>;
}

/** Operation edit: `null` when the clip would not change, so the revision does not advance. */
export function editClip(
  document: EditorDocument,
  clipId: string,
  label: string,
  update: (clip: VideoClip) => VideoClip,
): { document: EditorDocument; label: string } | null {
  const clip = findClip(document, clipId);
  const next = update(clip);
  if (sameJson(clip, next)) return null;
  return { document: replaceClip(document, next), label };
}

export function requireMedia(clip: VideoClip): void {
  if (clip.kind !== "media") fail("VIDEO_EDITOR_CLIP_KIND");
}
