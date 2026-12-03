import { z } from "zod";
import type { EditorDocument } from "../editor";
import {
  VIDEO_EDITOR_MAX_CLIPS,
  VIDEO_EDITOR_MAX_DURATION,
  VIDEO_EDITOR_MAX_TRACKS,
} from "../limits";
import { checkedStart, trackIndexOrFail } from "./clip-ops";
import {
  durationNumber,
  fail,
  identifier,
  overlayClipBase,
  positiveDuration,
  roundTime,
} from "./common";
import { visualClipShape } from "./compose";
import { defaultTrackName, nextTrackId } from "./track-utils";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream B owns this file: adjustment layers and nested sequences (clip kinds that
// carry no source media of their own).
//
// `adjustment` applies its visual fields (filters, colour, blend, transition, ...) to
// everything composited beneath it for its time range. It lives on a "video" track. Core
// does not enforce that placement: `validateAdjustmentPlacement` below does, after every
// edit. Tracks are drawn in list order (see client/composition.ts `activeClips`), so
// "beneath" means clips on tracks earlier in the track list.
//
// RENDER HOOK (stream C1): `drawAdjustment` in client/render/draw.ts snapshots the canvas
// drawn so far, applies the adjustment's filters and pixel effects and composites the copy
// back over the original using its opacity as strength. That path runs for the preview and
// the render-based export. Blending is handled by the draw stage's normal composite path.
//
// Nested sequences (compound clips) are deferred; see "Deferred: nested sequences" in
// README.md for the data model and the limits that make it a separate piece of work.

export const adjustmentClipSchema = z
  .strictObject({
    ...overlayClipBase,
    kind: z.literal("adjustment"),
    ...visualClipShape,
  })
  .strict();
export type AdjustmentClip = z.infer<typeof adjustmentClipSchema>;

/** Extra clip kinds spread into `videoClipSchema`. Keep as a non-empty tuple. */
export const layerClipSchemas = [adjustmentClipSchema] as const;

const EPSILON = 0.001;

function freeFor(document: EditorDocument, trackId: string, start: number, duration: number) {
  return document.clips.every(
    (clip) =>
      clip.trackId !== trackId ||
      start >= clip.start + clip.duration - EPSILON ||
      start + duration <= clip.start + EPSILON,
  );
}

const addAdjustmentLayer = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("add_adjustment_layer"),
      /** A video track. Default: the first video track free for the range, else a new one. */
      trackId: identifier.optional(),
      start: durationNumber,
      duration: positiveDuration,
      opacity: z.number().min(0).max(1).optional(),
    })
    .strict(),
  (document, operation, context) => {
    const start = checkedStart(operation.start);
    const duration = roundTime(operation.duration);
    if (start + duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
    if (document.clips.length >= VIDEO_EDITOR_MAX_CLIPS) fail("VIDEO_EDITOR_CLIP_LIMIT");
    let tracks = document.tracks;
    let trackId = operation.trackId;
    if (trackId !== undefined) {
      const track = tracks[trackIndexOrFail(document, trackId)]!;
      if (track.kind !== "video") fail("VIDEO_EDITOR_TRACK_KIND");
    } else {
      trackId = tracks.find(
        (track) =>
          track.kind === "video" && !track.locked && freeFor(document, track.id, start, duration),
      )?.id;
      if (trackId === undefined) {
        if (tracks.length >= VIDEO_EDITOR_MAX_TRACKS) fail("VIDEO_EDITOR_TRACK_LIMIT");
        trackId = nextTrackId(tracks, "video");
        tracks = [
          ...tracks,
          {
            id: trackId,
            kind: "video",
            name: defaultTrackName(tracks, "video"),
            muted: false,
            hidden: false,
          },
        ];
      }
    }
    const clip = {
      id: context.id(),
      kind: "adjustment" as const,
      trackId,
      start,
      duration,
      inPoint: 0 as const,
      opacity: operation.opacity ?? 1,
      volume: 0 as const,
      muted: true as const,
    };
    return {
      document: { ...document, tracks, clips: [...document.clips, clip] },
      label: "Add adjustment layer",
    };
  },
);

/** An adjustment clip must sit on a video track (moves, pastes and duplicates included). */
function validateAdjustmentPlacement(document: EditorDocument): void {
  for (const clip of document.clips) {
    if (clip.kind !== "adjustment") continue;
    const track = document.tracks.find((candidate) => candidate.id === clip.trackId);
    if (track && track.kind !== "video") fail("VIDEO_EDITOR_TRACK_KIND");
  }
}

export const layersFeature = {
  id: "layers",
  title: "Adjustment layers and nested sequences",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [addAdjustmentLayer] as const,
  validators: [validateAdjustmentPlacement],
  capabilities: { enums: { layerKinds: ["adjustment"] }, ranges: {} },
  agentNotes: [
    "add_adjustment_layer {trackId?, start, duration, opacity?} adds an adjustment clip to a video track (never an audio or title track); with no trackId it uses the first free video track or creates one. Its filters, colour, mask, opacity (as strength) and blend mode apply to everything composited beneath it on lower tracks, in the preview and the render-based export. Nested sequences are not available.",
  ],
} satisfies EditorFeature;
