import { z } from "zod";
import type { EditorDocument, MediaClip, VideoClip } from "../editor";
import { fail, identifier, ranged, roundTime, type NumberRange } from "./common";
import { VIDEO_EDITOR_MAX_DURATION } from "../limits";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream C2 owns this file: speed and reverse for media clips.
//
// `duration` stays the clip's length on the timeline. The source range it consumes is
// `duration * speed` seconds starting at `inPoint` (see `sourceSpan`), whichever direction
// it plays. Reversed clips play that same range backwards: timeline time 0 shows the END of
// the range. Core uses `sourceSpan` to keep a clip inside its asset, so with speed omitted
// nothing changes.
//
// Speed cap: 0.1x to 10x. The range was already part of the schema contract, so it stays;
// browsers accept media playbackRate far beyond it (0.0625 to 16 in Chromium). Above about
// 4x and below 0.25x some engines mute the element's audio, so audio is best-effort there
// (the panel says so). Presets in the inspector stop at 8x.

export const SPEED_RANGE = [0.1, 10] as const satisfies NumberRange;
/** Speeds the inspector offers as one-click presets. */
export const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8] as const;
/** Speeds outside this band may be silent in the browser's media element (best effort). */
export const SPEED_AUDIO_BAND = [0.25, 4] as const satisfies NumberRange;

export const speedMediaShape = {
  speed: ranged(SPEED_RANGE).optional(),
  reverse: z.boolean().optional(),
};

/** Seconds of source media a clip plays. */
export function sourceSpan(clip: { duration: number; speed?: number | undefined }): number {
  return clip.duration * clipPlaybackRate(clip);
}

/** Media playbackRate for a clip (1 when it has no speed). Shared with the audio graph. */
export function clipPlaybackRate(clip: { speed?: number | undefined }): number {
  const speed = clip.speed ?? 1;
  return Number.isFinite(speed) && speed > 0 ? speed : 1;
}

export function isReversed(clip: { reverse?: boolean | undefined }): boolean {
  return clip.reverse === true;
}

/**
 * Source time shown `clipTime` seconds after the clip starts. Forward clips start at
 * `inPoint`; reversed clips start at the end of their range and run back. `clipTime` may
 * exceed the clip's duration (transition tails read past the end); the result is never
 * negative.
 */
export function clipSourceTime(
  clip: {
    inPoint: number;
    duration: number;
    speed?: number | undefined;
    reverse?: boolean | undefined;
  },
  clipTime: number,
): number {
  const rate = clipPlaybackRate(clip);
  const time = clip.reverse
    ? clip.inPoint + clip.duration * rate - clipTime * rate
    : clip.inPoint + clipTime * rate;
  return Math.max(0, time);
}

/** Keeps a source time inside the asset (a frozen end frame instead of a seek past the end). */
export function clampSourceTime(time: number, assetDuration: number | null | undefined): number {
  if (assetDuration === null || assetDuration === undefined || !(assetDuration > 0))
    return Math.max(0, time);
  // Stay one tick inside the end: seeking to exactly `duration` can show a blank frame.
  return Math.max(0, Math.min(Math.max(0, assetDuration - 0.001), time));
}

/** Timeline seconds of spare source after a clip's end (Infinity for sources without limit). */
export function sourceHandleAfter(
  clip: MediaClip,
  assetDuration: number | null,
  isImage: boolean,
): number {
  if (isImage || assetDuration === null) return Number.POSITIVE_INFINITY;
  const rate = clipPlaybackRate(clip);
  if (clip.reverse) return Math.max(0, clip.inPoint / rate);
  return Math.max(0, (assetDuration - (clip.inPoint + clip.duration * rate)) / rate);
}

function mediaClipFor(document: EditorDocument, clipId: string): MediaClip {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) fail("VIDEO_EDITOR_CLIP_NOT_FOUND");
  if (clip.kind !== "media") fail("VIDEO_EDITOR_CLIP_KIND");
  return clip;
}

function assetKindOf(document: EditorDocument, clip: MediaClip) {
  const asset = document.assets.find((candidate) => candidate.id === clip.assetId);
  if (!asset) fail("VIDEO_EDITOR_ASSET_NOT_FOUND");
  return asset.kind;
}

function replaceClip(document: EditorDocument, clip: VideoClip): EditorDocument {
  return {
    ...document,
    clips: document.clips.map((candidate) => (candidate.id === clip.id ? clip : candidate)),
  };
}

function withoutField<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const { [key]: _removed, ...rest } = value;
  void _removed;
  return rest;
}

function overlapsOthers(document: EditorDocument, clip: VideoClip): boolean {
  const end = clip.start + clip.duration;
  return document.clips.some(
    (other) =>
      other.id !== clip.id &&
      other.trackId === clip.trackId &&
      clip.start < other.start + other.duration - 0.001 &&
      end > other.start + 0.001,
  );
}

const setClipSpeed = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_clip_speed"),
      clipId: identifier,
      speed: ranged(SPEED_RANGE),
      /**
       * "source" (default): the clip keeps the same source range, so its timeline length
       * becomes sourceSpan / speed. "duration": the clip keeps its timeline length and
       * consumes duration * speed seconds of source instead (must fit the asset).
       */
      keep: z.enum(["source", "duration"]).optional(),
    })
    .strict(),
  (document, operation) => {
    const clip = mediaClipFor(document, operation.clipId);
    if (assetKindOf(document, clip) === "image") fail("VIDEO_EDITOR_CLIP_KIND");
    const current = clip.speed ?? 1;
    const speed = Math.round(operation.speed * 10_000) / 10_000;
    if (Math.abs(speed - current) < 1e-9) return null;
    let next: MediaClip =
      speed === 1 ? (withoutField(clip, "speed") as MediaClip) : { ...clip, speed };
    if ((operation.keep ?? "source") === "source") {
      const duration = roundTime((clip.duration * current) / speed);
      if (duration < 0.02) fail("VIDEO_EDITOR_SPEED_DURATION");
      if (clip.start + duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
      next = { ...next, duration };
      if (overlapsOthers(document, next)) fail("VIDEO_EDITOR_OVERLAP");
    }
    return {
      document: replaceClip(document, next),
      label: speed === 1 ? "Reset speed" : `Speed ${speed}x`,
    };
  },
);

const setClipReverse = defineFeatureOperation(
  z
    .strictObject({ type: z.literal("set_clip_reverse"), clipId: identifier, reverse: z.boolean() })
    .strict(),
  (document, operation) => {
    const clip = mediaClipFor(document, operation.clipId);
    const kind = assetKindOf(document, clip);
    if (kind === "image") fail("VIDEO_EDITOR_CLIP_KIND");
    if (kind === "audio" && operation.reverse) fail("VIDEO_EDITOR_REVERSE_UNSUPPORTED");
    if ((clip.reverse ?? false) === operation.reverse) return null;
    const next: MediaClip = operation.reverse
      ? { ...clip, reverse: true }
      : (withoutField(clip, "reverse") as MediaClip);
    return {
      document: replaceClip(document, next),
      label: operation.reverse ? "Reverse clip" : "Play forward",
    };
  },
);

export const speedFeature = {
  id: "speed",
  title: "Speed and reverse",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [setClipSpeed, setClipReverse] as const,
  validators: [],
  hooks: {
    splitClip({ left, right }) {
      // Core maps the right half's inPoint as if the clip played forward. A reversed clip
      // plays its range from the end, so the earlier timeline part (left) holds the LATER
      // source and the later part (right) keeps the original in-point.
      if (left.kind !== "media" || right.kind !== "media" || !left.reverse) return { left, right };
      const rate = clipPlaybackRate(left);
      const originalIn = left.inPoint;
      return {
        left: { ...left, inPoint: roundTime(originalIn + right.duration * rate) },
        right: { ...right, inPoint: originalIn },
      };
    },
  },
  capabilities: { enums: {}, ranges: { speed: SPEED_RANGE } },
  agentNotes: [
    "set_clip_speed {clipId, speed 0.1..10, keep?} changes media playback speed (video or audio clips, not images). By default the clip keeps its source range so its timeline length becomes length*oldSpeed/newSpeed (rejected if that overlaps the next clip on the track); keep='duration' keeps the timeline length and consumes more or less source (must fit the asset). Speed 1 clears the setting. set_clip_reverse {clipId, reverse} plays the same source range backwards (video only; audio is silent while a clip is reversed). Keyframes and transitions are timeline-relative and do not stretch with speed.",
  ],
} satisfies EditorFeature;
