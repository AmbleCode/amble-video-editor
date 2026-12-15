// Clip operations (stream B): duplicate, ripple delete, close gap, multi-clip move, paste.
// Registered through the `tracks` feature. Every reducer is pure and returns a new document;
// overlap, asset-range and track-kind rules are enforced after the edit by the validators
// in tracks.ts and by core, so a reducer only has to build the intended result.
import { z } from "zod";
import type { EditorDocument, VideoClip } from "../editor";
import { VIDEO_EDITOR_MAX_CLIPS, VIDEO_EDITOR_MAX_DURATION } from "../limits";
import { parseClipData } from "./clip-schema";
import { durationNumber, fail, identifier, roundTime } from "./common";
import { defineFeatureOperation } from "./types";

export const EPSILON = 0.001;

export function clipOrFail(document: EditorDocument, clipId: string): VideoClip {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) fail("VIDEO_EDITOR_CLIP_NOT_FOUND");
  return clip;
}

export function trackIndexOrFail(document: EditorDocument, trackId: string): number {
  const index = document.tracks.findIndex((candidate) => candidate.id === trackId);
  if (index < 0) fail("VIDEO_EDITOR_TRACK_NOT_FOUND");
  return index;
}

export function clipsOnTrack(document: EditorDocument, trackId: string): VideoClip[] {
  return document.clips
    .filter((clip) => clip.trackId === trackId)
    .sort((left, right) => left.start - right.start);
}

/** Deep copy of plain clip data (keyframes and nested style objects included). */
export function cloneClip(clip: VideoClip): VideoClip {
  return JSON.parse(JSON.stringify(clip)) as VideoClip;
}

/** Returns the document with the given clips replaced by id; other clips are untouched. */
export function replaceClips(
  document: EditorDocument,
  changed: readonly VideoClip[],
): EditorDocument {
  const byId = new Map(changed.map((clip) => [clip.id, clip]));
  return { ...document, clips: document.clips.map((clip) => byId.get(clip.id) ?? clip) };
}

/** A timeline time in range, rounded to the editor's millisecond grid. */
export function checkedStart(value: number): number {
  if (!Number.isFinite(value) || value < -EPSILON || value > VIDEO_EDITOR_MAX_DURATION)
    fail("VIDEO_EDITOR_TIME");
  return roundTime(Math.max(0, value));
}

function checkClipRoom(document: EditorDocument, extra: number): void {
  if (document.clips.length + extra > VIDEO_EDITOR_MAX_CLIPS) fail("VIDEO_EDITOR_CLIP_LIMIT");
}

const duplicateClip = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("duplicate_clip"),
      clipId: identifier,
      start: durationNumber.optional(),
      trackId: identifier.optional(),
    })
    .strict(),
  (document, operation, context) => {
    const clip = clipOrFail(document, operation.clipId);
    const trackId = operation.trackId ?? clip.trackId;
    trackIndexOrFail(document, trackId);
    const sameTrack = trackId === clip.trackId;
    // Default: directly after the original on its own track, or at the same time elsewhere.
    const start = checkedStart(
      operation.start ?? (sameTrack ? clip.start + clip.duration : clip.start),
    );
    if (start + clip.duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
    checkClipRoom(document, 1);
    const copy = { ...cloneClip(clip), id: context.id(), trackId, start } as VideoClip;
    return { document: { ...document, clips: [...document.clips, copy] }, label: "Duplicate clip" };
  },
);

const rippleDeleteClip = defineFeatureOperation(
  z.strictObject({ type: z.literal("ripple_delete_clip"), clipId: identifier }).strict(),
  (document, operation) => {
    const clip = clipOrFail(document, operation.clipId);
    const end = clip.start + clip.duration;
    const clips: VideoClip[] = [];
    for (const candidate of document.clips) {
      if (candidate.id === clip.id) continue;
      if (candidate.trackId === clip.trackId && candidate.start >= end - EPSILON) {
        clips.push({
          ...candidate,
          start: roundTime(Math.max(0, candidate.start - clip.duration)),
        } as VideoClip);
      } else clips.push(candidate);
    }
    return { document: { ...document, clips }, label: "Ripple delete clip" };
  },
);

const closeGap = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("close_gap"),
      trackId: identifier,
      at: durationNumber.optional(),
    })
    .strict(),
  (document, operation) => {
    trackIndexOrFail(document, operation.trackId);
    const clips = clipsOnTrack(document, operation.trackId);
    const changed: VideoClip[] = [];
    if (operation.at !== undefined) {
      // The gap that contains `at`, including the empty space before the first clip.
      let from = 0;
      let found: { from: number; to: number } | null = null;
      for (const clip of clips) {
        if (
          clip.start - from > EPSILON &&
          operation.at >= from - EPSILON &&
          operation.at < clip.start
        ) {
          found = { from, to: clip.start };
          break;
        }
        from = Math.max(from, clip.start + clip.duration);
      }
      if (!found) fail("VIDEO_EDITOR_GAP_NOT_FOUND");
      const size = found.to - found.from;
      for (const clip of clips) {
        if (clip.start >= found.to - EPSILON) {
          changed.push({ ...clip, start: roundTime(Math.max(0, clip.start - size)) } as VideoClip);
        }
      }
    } else {
      // Pack every clip against the one before it. The first clip keeps its start.
      let cursor: number | null = null;
      for (const clip of clips) {
        let start = clip.start;
        if (cursor !== null && clip.start - cursor > EPSILON) {
          start = roundTime(cursor);
          changed.push({ ...clip, start } as VideoClip);
        }
        cursor = start + clip.duration;
      }
    }
    if (changed.length === 0) return null;
    return { document: replaceClips(document, changed), label: "Close gap" };
  },
);

const moveClips = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("move_clips"),
      clipIds: z.array(identifier).min(1).max(100),
      /** Seconds added to every clip's start. */
      offset: z.number().min(-VIDEO_EDITOR_MAX_DURATION).max(VIDEO_EDITOR_MAX_DURATION),
      /** Tracks to shift every clip by (positive = later in the track list). */
      trackOffset: z.number().int().min(-11).max(11).optional(),
    })
    .strict(),
  (document, operation) => {
    if (new Set(operation.clipIds).size !== operation.clipIds.length)
      fail("VIDEO_EDITOR_SELECTION_INVALID");
    const trackOffset = operation.trackOffset ?? 0;
    if (operation.offset === 0 && trackOffset === 0) return null;
    const moved = operation.clipIds.map((clipId) => {
      const clip = clipOrFail(document, clipId);
      const track = document.tracks[trackIndexOrFail(document, clip.trackId) + trackOffset];
      if (!track) fail("VIDEO_EDITOR_TRACK_NOT_FOUND");
      const start = checkedStart(clip.start + operation.offset);
      if (start + clip.duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
      return { ...clip, trackId: track.id, start } as VideoClip;
    });
    return { document: replaceClips(document, moved), label: `Move ${moved.length} clips` };
  },
);

const pasteClips = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("paste_clips"),
      /** Clip data as returned by get_video_clip or copied in the panel. Ids are replaced. */
      clips: z.array(z.record(z.string(), z.unknown())).min(1).max(50),
      /** Timeline time of the earliest pasted clip. */
      start: durationNumber,
      /** Track for the pasted clips; with several source tracks it anchors the first one. */
      trackId: identifier.optional(),
    })
    .strict(),
  (document, operation, context) => {
    const pasted = operation.clips.map((data) => parseClipData<VideoClip>(data));
    checkClipRoom(document, pasted.length);
    const earliest = Math.min(...pasted.map((clip) => clip.start));
    const sourceTracks = [...new Set(pasted.map((clip) => clip.trackId))];
    const indexOf = (trackId: string) => document.tracks.findIndex((track) => track.id === trackId);
    let targetFor: (clip: VideoClip) => string;
    const requested = operation.trackId;
    if (requested !== undefined) {
      const anchor = trackIndexOrFail(document, requested);
      if (sourceTracks.length === 1) {
        targetFor = () => requested;
      } else {
        const sourceIndexes = sourceTracks.map(indexOf);
        if (sourceIndexes.some((index) => index < 0)) fail("VIDEO_EDITOR_TRACK_NOT_FOUND");
        const delta = anchor - Math.min(...sourceIndexes);
        targetFor = (clip) => {
          const track = document.tracks[indexOf(clip.trackId) + delta];
          if (!track) fail("VIDEO_EDITOR_TRACK_NOT_FOUND");
          return track.id;
        };
      }
    } else {
      if (sourceTracks.some((trackId) => indexOf(trackId) < 0))
        fail("VIDEO_EDITOR_TRACK_NOT_FOUND");
      targetFor = (clip) => clip.trackId;
    }
    const copies = pasted.map((clip) => {
      const start = checkedStart(operation.start + (clip.start - earliest));
      if (start + clip.duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
      return Object.assign({}, clip, {
        id: context.id(),
        trackId: targetFor(clip),
        start,
      }) as VideoClip;
    });
    return {
      document: { ...document, clips: [...document.clips, ...copies] },
      label: copies.length === 1 ? "Paste clip" : `Paste ${copies.length} clips`,
    };
  },
);

export const CLIP_OPERATIONS = [
  duplicateClip,
  rippleDeleteClip,
  closeGap,
  moveClips,
  pasteClips,
] as const;
