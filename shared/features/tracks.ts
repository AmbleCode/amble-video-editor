import { z } from "zod";
import type { EditorDocument } from "../editor";
import { VIDEO_EDITOR_MAX_TRACKS } from "../limits";
import { CLIP_OPERATIONS, trackIndexOrFail } from "./clip-ops";
import { fail, identifier } from "./common";
import { defaultTrackName, nextTrackId } from "./track-utils";
import { TRIM_OPERATIONS } from "./trim-ops";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream B owns this file: track management (add, remove, reorder, lock, solo) and the
// clip operations in clip-ops.ts and trim-ops.ts, all registered through this feature.
//
// `locked` blocks edits to a track's clips; `solo` shows and plays only soloed tracks (the
// pure helpers `isTrackVisible` / `isTrackAudible` in track-utils.ts decide). Both are
// absent (false) on every v1 track, and are stored only while true. `muted`, `hidden` and
// renaming stay in core (`set_track`).
//
// Locking is enforced once, centrally: `finishEdit` in shared/editor.ts calls
// `assertLockedTracksUntouched` (track-utils.ts) with the document before and after every
// edit, so add/move/trim/split/remove, every feature operation and every batch member are
// rejected with VIDEO_EDITOR_TRACK_LOCKED when they would change a clip on a locked track.
// Track operations (add_track, reorder_track, set_track_state) do not touch clips and stay
// allowed; remove_track refuses a locked track.

export {
  assertLockedTracksUntouched,
  hasSolo,
  isTrackAudible,
  isTrackVisible,
} from "./track-utils";
export type { TrackFlags } from "./track-utils";

export const tracksTrackShape = {
  locked: z.boolean().optional(),
  solo: z.boolean().optional(),
};

const EPSILON = 0.001;

const trackKind = z.enum(["video", "audio", "title"]);

const addTrack = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("add_track"),
      kind: trackKind,
      name: z.string().min(1).max(80).optional(),
      /** Position in the track list (0 = first). Default: after the last track. */
      index: z.number().int().min(0).max(VIDEO_EDITOR_MAX_TRACKS).optional(),
    })
    .strict(),
  (document, operation) => {
    if (document.tracks.length >= VIDEO_EDITOR_MAX_TRACKS) fail("VIDEO_EDITOR_TRACK_LIMIT");
    const index = operation.index ?? document.tracks.length;
    if (index > document.tracks.length) fail("VIDEO_EDITOR_TRACK_INDEX");
    const track = {
      id: nextTrackId(document.tracks, operation.kind),
      kind: operation.kind,
      name: operation.name ?? defaultTrackName(document.tracks, operation.kind),
      muted: false,
      hidden: false,
    };
    const tracks = [...document.tracks];
    tracks.splice(index, 0, track);
    return { document: { ...document, tracks }, label: `Add track ${track.name}` };
  },
);

const removeTrack = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("remove_track"),
      trackId: identifier,
      /** Also delete the clips on the track. Without it a track with clips is refused. */
      deleteClips: z.boolean().optional(),
    })
    .strict(),
  (document, operation) => {
    trackIndexOrFail(document, operation.trackId);
    const track = document.tracks.find((candidate) => candidate.id === operation.trackId)!;
    if (track.locked) fail("VIDEO_EDITOR_TRACK_LOCKED");
    if (document.tracks.length <= 1) fail("VIDEO_EDITOR_TRACK_LAST");
    const hasClips = document.clips.some((clip) => clip.trackId === track.id);
    if (hasClips && !operation.deleteClips) fail("VIDEO_EDITOR_TRACK_NOT_EMPTY");
    return {
      document: {
        ...document,
        tracks: document.tracks.filter((candidate) => candidate.id !== track.id),
        clips: document.clips.filter((clip) => clip.trackId !== track.id),
      },
      label: `Remove track ${track.name}`,
    };
  },
);

const reorderTrack = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("reorder_track"),
      trackId: identifier,
      /** Final position in the track list (0 = first). */
      index: z
        .number()
        .int()
        .min(0)
        .max(VIDEO_EDITOR_MAX_TRACKS - 1),
    })
    .strict(),
  (document, operation) => {
    const from = trackIndexOrFail(document, operation.trackId);
    if (operation.index >= document.tracks.length) fail("VIDEO_EDITOR_TRACK_INDEX");
    if (from === operation.index) return null;
    const tracks = [...document.tracks];
    const [track] = tracks.splice(from, 1);
    tracks.splice(operation.index, 0, track!);
    return { document: { ...document, tracks }, label: `Move track ${track!.name}` };
  },
);

const setTrackState = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_track_state"),
      trackId: identifier,
      locked: z.boolean().optional(),
      solo: z.boolean().optional(),
    })
    .strict(),
  (document, operation) => {
    const track = document.tracks.find((candidate) => candidate.id === operation.trackId);
    if (!track) return fail("VIDEO_EDITOR_TRACK_NOT_FOUND");
    const locked = operation.locked ?? track.locked === true;
    const solo = operation.solo ?? track.solo === true;
    if (locked === (track.locked === true) && solo === (track.solo === true)) return null;
    // Stored only while true, so a v1 project stays byte-identical until a flag is used.
    const { locked: _locked, solo: _solo, ...rest } = track;
    const next = { ...rest, ...(locked ? { locked } : {}), ...(solo ? { solo } : {}) };
    const parts = [
      operation.locked !== undefined ? (locked ? "Lock" : "Unlock") : null,
      operation.solo !== undefined ? (solo ? "Solo" : "Unsolo") : null,
    ].filter(Boolean);
    return {
      document: {
        ...document,
        tracks: document.tracks.map((candidate) => (candidate.id === track.id ? next : candidate)),
      },
      label: `${parts.join(" and ")} ${track.name}`,
    };
  },
);

/** Clips on one track may never overlap. Core checks its own operations; this covers all. */
function validateNoOverlap(document: EditorDocument): void {
  const byTrack = new Map<string, EditorDocument["clips"]>();
  for (const clip of document.clips) {
    const lane = byTrack.get(clip.trackId);
    if (lane) lane.push(clip);
    else byTrack.set(clip.trackId, [clip]);
  }
  for (const lane of byTrack.values()) {
    const sorted = [...lane].sort((left, right) => left.start - right.start);
    for (let index = 1; index < sorted.length; index += 1) {
      const previous = sorted[index - 1]!;
      if (sorted[index]!.start < previous.start + previous.duration - EPSILON)
        fail("VIDEO_EDITOR_OVERLAP");
    }
  }
}

export const tracksFeature = {
  id: "tracks",
  title:
    "Track and clip operations: tracks, lock, solo, duplicate, ripple, gaps, paste, slip, slide, roll",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [
    addTrack,
    removeTrack,
    reorderTrack,
    setTrackState,
    ...CLIP_OPERATIONS,
    ...TRIM_OPERATIONS,
  ] as const,
  validators: [validateNoOverlap],
  capabilities: {
    enums: { trackStates: ["locked", "solo"] },
    ranges: {
      "moveClips.offset": [-3600, 3600],
      "moveClips.trackOffset": [-11, 11],
      "slip.by": [-3600, 3600],
    },
  },
  agentNotes: [
    "Tracks (at most 12): add_track {kind, name?, index?} appends a video, audio or title track; remove_track {trackId, deleteClips?} refuses a track that still has clips unless deleteClips is true, and never removes the last track; reorder_track {trackId, index} sets the final position (higher tracks are drawn on top of lower ones); set_track_state {trackId, locked?, solo?} locks a track (VIDEO_EDITOR_TRACK_LOCKED rejects every edit to its clips) or solos it (while any track is soloed, only soloed tracks are shown and heard in preview and export). Rename and mute/hide use set_track.",
    "Clip operations: duplicate_clip {clipId, start?, trackId?} copies a clip with a new ID (default: right after the original); ripple_delete_clip {clipId} removes a clip and moves later clips on the same track earlier by its length; close_gap {trackId, at?} removes the empty span containing time `at`, or with no `at` packs every later clip against the one before it; move_clips {clipIds, offset, trackOffset?} moves several clips together and keeps their relative timing; paste_clips {clips, start, trackId?} inserts copies of clip data (as returned by get_video_clip) with new IDs, the earliest at `start`.",
    "Advanced trims (rejected, never clamped, when they leave the source media; speed is accounted for): slip_clip {clipId, by} shifts the source in-point by `by` source seconds and keeps timing; slide_clip {clipId, start} moves a clip and trims the touching neighbours so nothing else shifts; roll_edit {leftClipId, rightClipId, at} moves the cut between two touching clips on one track. Reversed clips cannot be slid or rolled.",
  ],
} satisfies EditorFeature;
