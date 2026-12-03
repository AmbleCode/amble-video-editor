// Advanced trim edits (stream B): slip, slide and roll. Registered through the `tracks`
// feature. All three are expressed as plain clip changes (start, duration, inPoint) and
// validated afterwards by core (`validateAssetLink` bounds the source range, speed-aware
// through `sourceSpan`) and by the overlap validator in tracks.ts.
import { z } from "zod";
import type { EditorDocument, MediaClip, VideoAsset, VideoClip } from "../editor";
import { VIDEO_EDITOR_MAX_DURATION } from "../limits";
import { EPSILON, checkedStart, clipOrFail, clipsOnTrack, replaceClips } from "./clip-ops";
import { durationNumber, fail, identifier, roundTime } from "./common";
import { sourceSpan } from "./speed";
import { defineFeatureOperation } from "./types";

const MIN_DURATION = 0.02;

function assetOf(document: EditorDocument, clip: MediaClip): VideoAsset | undefined {
  return document.assets.find((asset) => asset.id === clip.assetId);
}

/** Reversed media plays its source backwards, so the head/tail maths below does not apply. */
function rejectReversed(clip: VideoClip): void {
  if (clip.kind === "media" && clip.reverse === true) fail("VIDEO_EDITOR_EDIT_UNSUPPORTED");
}

/** Moves the clip's start by `delta` and keeps its end: the source in-point follows. */
function headTrim(document: EditorDocument, clip: VideoClip, delta: number): VideoClip {
  rejectReversed(clip);
  const start = roundTime(clip.start + delta);
  const duration = roundTime(clip.duration - delta);
  if (start < 0 || start > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
  if (duration < MIN_DURATION) fail("VIDEO_EDITOR_TIME");
  if (clip.kind !== "media" || assetOf(document, clip)?.kind === "image") {
    return { ...clip, start, duration } as VideoClip;
  }
  const inPoint = roundTime(clip.inPoint + delta * (clip.speed ?? 1));
  if (inPoint < -EPSILON) fail("VIDEO_EDITOR_MEDIA_RANGE");
  return { ...clip, start, duration, inPoint: Math.max(0, inPoint) } as VideoClip;
}

/** Moves the clip's end by changing its length. Core bounds the result by the asset. */
function tailTrim(clip: VideoClip, delta: number): VideoClip {
  rejectReversed(clip);
  const duration = roundTime(clip.duration + delta);
  if (duration < MIN_DURATION || clip.start + duration > VIDEO_EDITOR_MAX_DURATION)
    fail("VIDEO_EDITOR_TIME");
  return { ...clip, duration } as VideoClip;
}

const slipClip = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("slip_clip"),
      clipId: identifier,
      /** Source seconds added to the in-point; negative shows earlier footage. */
      by: z.number().min(-VIDEO_EDITOR_MAX_DURATION).max(VIDEO_EDITOR_MAX_DURATION),
    })
    .strict(),
  (document, operation) => {
    const clip = clipOrFail(document, operation.clipId);
    if (clip.kind !== "media") fail("VIDEO_EDITOR_CLIP_KIND");
    const asset = assetOf(document, clip);
    if (!asset) fail("VIDEO_EDITOR_ASSET_NOT_FOUND");
    // A still image has no footage to slide.
    if (asset.kind === "image" || asset.duration === null) fail("VIDEO_EDITOR_CLIP_KIND");
    if (operation.by === 0) return null;
    const inPoint = roundTime(clip.inPoint + operation.by);
    if (inPoint < 0) fail("VIDEO_EDITOR_MEDIA_RANGE");
    if (roundTime(inPoint + sourceSpan(clip)) > roundTime(asset.duration) + EPSILON)
      fail("VIDEO_EDITOR_MEDIA_RANGE");
    return {
      document: replaceClips(document, [{ ...clip, inPoint } as VideoClip]),
      label: "Slip clip",
    };
  },
);

const slideClip = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("slide_clip"),
      clipId: identifier,
      /** New timeline start. The neighbours' cut points move with it. */
      start: durationNumber,
    })
    .strict(),
  (document, operation) => {
    const clip = clipOrFail(document, operation.clipId);
    const start = checkedStart(operation.start);
    const delta = roundTime(start - clip.start);
    if (delta === 0) return null;
    if (start + clip.duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
    const lane = clipsOnTrack(document, clip.trackId);
    const end = clip.start + clip.duration;
    const previous = lane.find(
      (candidate) =>
        candidate.id !== clip.id &&
        Math.abs(candidate.start + candidate.duration - clip.start) <= EPSILON,
    );
    const next = lane.find(
      (candidate) => candidate.id !== clip.id && Math.abs(candidate.start - end) <= EPSILON,
    );
    if (!previous && !next) fail("VIDEO_EDITOR_NO_NEIGHBOUR");
    const changed: VideoClip[] = [{ ...clip, start } as VideoClip];
    if (previous) changed.push(tailTrim(previous, delta));
    if (next) changed.push(headTrim(document, next, delta));
    return { document: replaceClips(document, changed), label: "Slide clip" };
  },
);

const rollEdit = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("roll_edit"),
      leftClipId: identifier,
      rightClipId: identifier,
      /** New timeline time of the cut between the two clips. */
      at: durationNumber,
    })
    .strict(),
  (document, operation) => {
    const left = clipOrFail(document, operation.leftClipId);
    const right = clipOrFail(document, operation.rightClipId);
    if (left.id === right.id || left.trackId !== right.trackId) fail("VIDEO_EDITOR_NOT_ADJACENT");
    if (Math.abs(left.start + left.duration - right.start) > EPSILON)
      fail("VIDEO_EDITOR_NOT_ADJACENT");
    const at = checkedStart(operation.at);
    const delta = roundTime(at - right.start);
    if (delta === 0) return null;
    return {
      document: replaceClips(document, [tailTrim(left, delta), headTrim(document, right, delta)]),
      label: "Roll edit",
    };
  },
);

export const TRIM_OPERATIONS = [slipClip, slideClip, rollEdit] as const;
