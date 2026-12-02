import { z } from "zod";
import {
  durationNumber,
  fail,
  hexColor,
  identifier,
  overlayClipBase,
  positiveDuration,
  roundTime,
} from "./features/common";
import {
  EDITOR_FEATURES,
  documentShape,
  featureOperationSchemas,
  layerClipSchemas,
  mediaClipShape,
  titleStyleExtension,
  trackShape,
  visualClipShape,
} from "./features";
import type { EditorFeature } from "./features/types";
import { exportOptionFields } from "./export-options";
import { shapeStyleSchema } from "./features/shapes";
import { sourceSpan } from "./features/speed";
import { removeSilences, removeSilencesSchema } from "./features/silence-ops";
import { bindClipSchema } from "./features/clip-schema";
import { assertLockedTracksUntouched } from "./features/track-utils";
import {
  VIDEO_EDITOR_MAX_ASSETS,
  VIDEO_EDITOR_MAX_CLIPS,
  VIDEO_EDITOR_EXPORT_STALE_MS,
  VIDEO_EDITOR_MAX_DURATION,
  VIDEO_EDITOR_MAX_EXPORT_BYTES,
  VIDEO_EDITOR_MAX_IMPORT_BYTES,
  VIDEO_EDITOR_MAX_TRACKS,
  VIDEO_EDITOR_SCHEMA_VERSION,
} from "./limits";

export * from "./limits";

const timestamp = z.string().min(1).max(40);
const titleStyle = z
  .strictObject({
    text: z.string().min(1).max(500),
    fontSize: z.number().min(8).max(400),
    color: hexColor,
    background: hexColor,
    position: z.enum(["top", "middle", "bottom"]),
    ...titleStyleExtension,
  })
  .strict();

export const videoAssetSchema = z
  .strictObject({
    id: identifier,
    kind: z.enum(["video", "audio", "image"]),
    name: z.string().min(1).max(200),
    mime: z.string().min(1).max(100),
    bytes: z.number().int().min(0).max(VIDEO_EDITOR_MAX_IMPORT_BYTES),
    duration: durationNumber.nullable(),
    width: z.number().int().min(1).max(16_384).nullable(),
    height: z.number().int().min(1).max(16_384).nullable(),
    missing: z.boolean(),
    source: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("store"), key: z.string().min(1).max(300) }).strict(),
      z.strictObject({ kind: z.literal("workspace"), path: z.string().min(1).max(4096) }).strict(),
    ]),
  })
  .strict();
export type VideoAsset = z.infer<typeof videoAssetSchema>;

export const videoTrackSchema = z
  .strictObject({
    id: identifier,
    kind: z.enum(["video", "audio", "title"]),
    name: z.string().min(1).max(80),
    muted: z.boolean(),
    hidden: z.boolean(),
    ...trackShape,
  })
  .strict();
export type VideoTrack = z.infer<typeof videoTrackSchema>;

const mediaClipSchema = z
  .strictObject({
    id: identifier,
    kind: z.literal("media"),
    trackId: identifier,
    assetId: identifier,
    start: durationNumber,
    duration: positiveDuration,
    inPoint: durationNumber,
    opacity: z.number().min(0).max(1),
    volume: z.number().min(0).max(2),
    muted: z.boolean(),
    ...visualClipShape,
    ...mediaClipShape,
  })
  .strict();
const titleClipSchema = z
  .strictObject({
    ...overlayClipBase,
    kind: z.literal("title"),
    title: titleStyle,
    ...visualClipShape,
  })
  .strict();
const shapeClipSchema = z
  .strictObject({
    ...overlayClipBase,
    kind: z.literal("shape"),
    shape: shapeStyleSchema,
    ...visualClipShape,
  })
  .strict();
export const videoClipSchema = z.discriminatedUnion("kind", [
  mediaClipSchema,
  titleClipSchema,
  shapeClipSchema,
  ...layerClipSchemas,
]);
export type VideoClip = z.infer<typeof videoClipSchema>;
// Stream B: lets paste_clips validate clip data without importing this module at load time.
bindClipSchema(videoClipSchema);
export type MediaClip = z.infer<typeof mediaClipSchema>;
export type TitleClip = z.infer<typeof titleClipSchema>;
export type ShapeClip = z.infer<typeof shapeClipSchema>;
export type VideoClipKind = VideoClip["kind"];

/** Clips with no source media. */
export function isOverlayClip(clip: VideoClip): clip is Exclude<VideoClip, MediaClip> {
  return clip.kind !== "media";
}

export const editorDocumentSchema = z
  .strictObject({
    schemaVersion: z.literal(VIDEO_EDITOR_SCHEMA_VERSION),
    revision: z.number().int().min(1),
    title: z.string().min(1).max(120),
    width: z.number().int().min(160).max(7680),
    height: z.number().int().min(160).max(4320),
    fps: z.number().int().min(1).max(60),
    background: hexColor,
    updatedAt: timestamp,
    assets: z.array(videoAssetSchema).max(VIDEO_EDITOR_MAX_ASSETS),
    tracks: z.array(videoTrackSchema).min(1).max(VIDEO_EDITOR_MAX_TRACKS),
    clips: z.array(videoClipSchema).max(VIDEO_EDITOR_MAX_CLIPS),
    ...documentShape,
  })
  .strict();
export type EditorDocument = z.infer<typeof editorDocumentSchema>;

export const editorActorSchema = z.enum(["manual", "agent"]);
export type EditorActor = z.infer<typeof editorActorSchema>;

const addClip = z
  .strictObject({
    type: z.literal("add_clip"),
    trackId: identifier,
    assetId: identifier,
    start: durationNumber.optional(),
    inPoint: durationNumber.optional(),
    duration: positiveDuration.optional(),
  })
  .strict();
const moveClip = z
  .strictObject({
    type: z.literal("move_clip"),
    clipId: identifier,
    start: durationNumber,
    trackId: identifier.optional(),
  })
  .strict();
const trimClip = z
  .strictObject({
    type: z.literal("trim_clip"),
    clipId: identifier,
    inPoint: durationNumber,
    duration: positiveDuration,
  })
  .strict();
const splitClip = z
  .strictObject({
    type: z.literal("split_clip"),
    clipId: identifier,
    at: durationNumber,
  })
  .strict();
const removeClip = z.strictObject({ type: z.literal("remove_clip"), clipId: identifier }).strict();
const addTitle = z
  .strictObject({
    type: z.literal("add_title"),
    trackId: identifier.optional(),
    text: z.string().min(1).max(500),
    start: durationNumber,
    duration: positiveDuration,
    fontSize: z.number().min(8).max(400).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    background: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    position: z.enum(["top", "middle", "bottom"]).optional(),
  })
  .strict();
const setTitle = z
  .strictObject({
    type: z.literal("set_title"),
    clipId: identifier,
    text: z.string().min(1).max(500).optional(),
    fontSize: z.number().min(8).max(400).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    background: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    position: z.enum(["top", "middle", "bottom"]).optional(),
  })
  .strict();
const setClip = z
  .strictObject({
    type: z.literal("set_clip"),
    clipId: identifier,
    opacity: z.number().min(0).max(1).optional(),
    volume: z.number().min(0).max(2).optional(),
    muted: z.boolean().optional(),
  })
  .strict();
const setTrack = z
  .strictObject({
    type: z.literal("set_track"),
    trackId: identifier,
    name: z.string().min(1).max(80).optional(),
    muted: z.boolean().optional(),
    hidden: z.boolean().optional(),
  })
  .strict();
const setDocument = z
  .strictObject({
    type: z.literal("set_document"),
    title: z.string().min(1).max(120).optional(),
    width: z.number().int().min(160).max(7680).optional(),
    height: z.number().int().min(160).max(4320).optional(),
    fps: z.number().int().min(1).max(60).optional(),
    background: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
  })
  .strict();

/** Core operations. Feature operations (shared/features) are appended below. */
const coreOperationSchemas = [
  addClip,
  moveClip,
  trimClip,
  splitClip,
  removeClip,
  addTitle,
  setTitle,
  setClip,
  setTrack,
  setDocument,
  removeSilencesSchema,
] as const;
export const CORE_OPERATION_TYPES: readonly string[] = coreOperationSchemas.map(
  (schema) => schema.shape.type.value,
);
export const singleEditorOperationSchema = z.discriminatedUnion("type", [
  ...coreOperationSchemas,
  ...featureOperationSchemas,
]);
export type SingleEditorOperation = z.infer<typeof singleEditorOperationSchema>;
export const editorOperationSchema = z.union([
  singleEditorOperationSchema,
  z
    .strictObject({
      type: z.literal("batch"),
      operations: z.array(singleEditorOperationSchema).min(1).max(20),
    })
    .strict(),
]);
export type EditorOperation = z.infer<typeof editorOperationSchema>;

export const exportJobStatusSchema = z.enum([
  "queued",
  "rendering",
  "completed",
  "failed",
  "cancelled",
  "unknown",
]);
export type ExportJobStatus = z.infer<typeof exportJobStatusSchema>;

export const exportOutputSchema = z
  .strictObject({
    key: z.string().min(1).max(300),
    name: z.string().min(1).max(200),
    mime: z.string().min(1).max(100),
    bytes: z.number().int().min(1).max(VIDEO_EDITOR_MAX_EXPORT_BYTES),
    duration: positiveDuration,
  })
  .strict();
export type ExportOutput = z.infer<typeof exportOutputSchema>;

export const exportJobSchema = z
  .strictObject({
    id: identifier,
    status: z.enum(["queued", "rendering", "completed", "failed", "cancelled"]),
    revision: z.number().int().min(1),
    fps: z.number().int().min(1).max(60),
    format: z.enum(["webm", "mp4"]),
    createdAt: timestamp,
    updatedAt: timestamp,
    claimedBy: z.string().min(1).max(64).nullable(),
    progress: z.number().min(0).max(1).nullable(),
    output: exportOutputSchema.nullable(),
    error: z.string().min(1).max(200).nullable(),
    // Stream F: optional export options (preset, size, bitrates, range). Absent on older jobs.
    ...exportOptionFields,
  })
  .strict();
export type ExportJob = z.infer<typeof exportJobSchema>;
export const exportJobViewSchema = exportJobSchema.extend({ status: exportJobStatusSchema });
export type ExportJobView = z.infer<typeof exportJobViewSchema>;

export const editorSnapshotSchema = z
  .strictObject({
    document: editorDocumentSchema,
    canUndo: z.boolean(),
    canRedo: z.boolean(),
    undoLabel: z.string().max(200).nullable(),
    redoLabel: z.string().max(200).nullable(),
    jobs: z.array(exportJobViewSchema).max(8),
    // Stream F: which video project of the workspace this snapshot is. Panels pin edits to it.
    videoProjectId: z.string().min(1).max(64).optional(),
    limits: z
      .strictObject({
        assets: z.number().int(),
        clips: z.number().int(),
        duration: z.number(),
        importBytes: z.number().int(),
      })
      .strict(),
  })
  .strict();
export type EditorSnapshot = z.infer<typeof editorSnapshotSchema>;

export function defaultEditorDocument(now: string): EditorDocument {
  return {
    schemaVersion: VIDEO_EDITOR_SCHEMA_VERSION,
    revision: 1,
    title: "Untitled video",
    width: 1920,
    height: 1080,
    fps: 30,
    background: "#000000",
    updatedAt: now,
    assets: [],
    tracks: [
      { id: "V1", kind: "video", name: "Video 1", muted: false, hidden: false },
      { id: "A1", kind: "audio", name: "Audio 1", muted: false, hidden: false },
      { id: "T1", kind: "title", name: "Titles", muted: false, hidden: false },
    ],
    clips: [],
  };
}

export function projectDuration(document: EditorDocument): number {
  let duration = 0;
  for (const clip of document.clips) duration = Math.max(duration, clip.start + clip.duration);
  return roundTime(duration);
}

function checkTime(value: number | undefined, code: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value < 0 || value > VIDEO_EDITOR_MAX_DURATION) fail(code);
  return roundTime(value);
}

function assetFor(document: EditorDocument, assetId: string): VideoAsset {
  const asset = document.assets.find((candidate) => candidate.id === assetId);
  if (!asset) fail("VIDEO_EDITOR_ASSET_NOT_FOUND");
  return asset;
}

function trackFor(document: EditorDocument): VideoTrack[] {
  return document.tracks;
}

function trackById(document: EditorDocument, trackId: string): VideoTrack {
  const track = trackFor(document).find((candidate) => candidate.id === trackId);
  if (!track) fail("VIDEO_EDITOR_TRACK_NOT_FOUND");
  return track;
}

function clipById(document: EditorDocument, clipId: string): VideoClip {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) fail("VIDEO_EDITOR_CLIP_NOT_FOUND");
  return clip;
}

function accepts(track: VideoTrack, asset: VideoAsset): boolean {
  if (track.kind === "video") return asset.kind === "video" || asset.kind === "image";
  if (track.kind === "audio") return asset.kind === "audio";
  return false;
}

function assertNoOverlap(
  clips: VideoClip[],
  candidate: { id: string; trackId: string; start: number; duration: number },
): void {
  const end = candidate.start + candidate.duration;
  for (const clip of clips) {
    if (clip.id === candidate.id || clip.trackId !== candidate.trackId) continue;
    const otherEnd = clip.start + clip.duration;
    if (candidate.start < otherEnd - 0.001 && end > clip.start + 0.001)
      fail("VIDEO_EDITOR_OVERLAP");
  }
}

function mediaLimit(asset: VideoAsset): number | null {
  return asset.duration === null || asset.kind === "image" ? null : asset.duration;
}

function validateAssetLink(document: EditorDocument, clip: VideoClip): void {
  const track = trackById(document, clip.trackId);
  if (clip.kind === "title" || clip.kind === "shape") {
    if (track.kind !== "title") fail("VIDEO_EDITOR_TRACK_KIND");
    return;
  }
  // Other overlay kinds (adjustment, ...) are placed by their own feature validator.
  if (clip.kind !== "media") return;
  const asset = assetFor(document, clip.assetId);
  if (!accepts(track, asset)) fail("VIDEO_EDITOR_TRACK_KIND");
  const limit = mediaLimit(asset);
  if (limit !== null && roundTime(clip.inPoint + sourceSpan(clip)) > roundTime(limit) + 0.001)
    fail("VIDEO_EDITOR_MEDIA_RANGE");
}

function validateFeatures(document: EditorDocument, features: readonly EditorFeature[]): void {
  for (const feature of features) {
    for (const validate of feature.validators) validate(document);
  }
}

export interface EditContext {
  now: string;
  actor: EditorActor;
  id(): string;
}

export interface EditResult {
  document: EditorDocument;
  label: string;
  changed: boolean;
}

function unchanged(document: EditorDocument): EditResult {
  return { document, label: "No change", changed: false };
}

function finishEdit(
  document: EditorDocument,
  context: EditContext,
  label: string,
  features: readonly EditorFeature[],
  before?: EditorDocument,
): EditResult {
  // Stream B: a locked track keeps its clips. Checked here so every operation, including
  // feature operations and batch members, honours it (see shared/features/tracks.ts).
  if (before) assertLockedTracksUntouched(before, document);
  for (const clip of document.clips) validateAssetLink(document, clip);
  validateFeatures(document, features);
  return {
    document: {
      ...document,
      revision: document.revision + 1,
      updatedAt: context.now,
    },
    label,
    changed: true,
  };
}

/**
 * Applies one operation (or a batch) and returns the next document without mutating the
 * input. Core operations are handled here; any other `type` is dispatched to the feature
 * that owns it (`features`, default the registry in shared/features).
 */
export function applyEditorOperation(
  input: EditorDocument,
  operation: EditorOperation,
  context: EditContext,
  features: readonly EditorFeature[] = EDITOR_FEATURES,
): EditResult {
  const finish = (document: EditorDocument, edit: EditContext, label: string) =>
    finishEdit(document, edit, label, features, input);
  if (operation.type === "batch") {
    let current = input;
    let changed = false;
    const labels: string[] = [];
    for (const child of operation.operations) {
      const result = applyEditorOperation(current, child, context, features);
      current = result.document;
      changed = changed || result.changed;
      if (result.changed) labels.push(result.label);
    }
    return {
      document: changed
        ? { ...current, revision: input.revision + 1, updatedAt: context.now }
        : input,
      label: labels.join(", ").slice(0, 200) || "No change",
      changed,
    };
  }
  const document: EditorDocument = {
    ...input,
    assets: input.assets.map((asset) => ({ ...asset })),
    tracks: input.tracks.map((track) => ({ ...track })),
    clips: input.clips.map((clip) => ({ ...clip })),
  };
  switch (operation.type) {
    case "add_clip": {
      const asset = assetFor(document, operation.assetId);
      const track = trackById(document, operation.trackId);
      if (!accepts(track, asset)) fail("VIDEO_EDITOR_TRACK_KIND");
      const start =
        checkTime(operation.start, "VIDEO_EDITOR_TIME") ??
        roundTime(
          Math.max(
            0,
            ...document.clips
              .filter((clip) => clip.trackId === track.id)
              .map((clip) => clip.start + clip.duration),
          ),
        );
      const inPoint = checkTime(operation.inPoint, "VIDEO_EDITOR_TIME") ?? 0;
      const limit = mediaLimit(asset);
      // Never invent a length: an asset whose duration was not recorded needs an explicit one.
      if (limit === null && asset.kind !== "image" && operation.duration === undefined)
        fail("VIDEO_EDITOR_DURATION_UNKNOWN");
      const available = limit === null ? VIDEO_EDITOR_MAX_DURATION : Math.max(0, limit - inPoint);
      const requested =
        operation.duration ?? (asset.kind === "image" ? 5 : Math.min(available, 30));
      const duration = checkTime(requested, "VIDEO_EDITOR_TIME") ?? 0;
      if (duration < 0.02 || available < 0.02) fail("VIDEO_EDITOR_MEDIA_RANGE");
      if (limit !== null && roundTime(inPoint + duration) > roundTime(limit) + 0.001)
        fail("VIDEO_EDITOR_MEDIA_RANGE");
      if (start + duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
      if (document.clips.length >= VIDEO_EDITOR_MAX_CLIPS) fail("VIDEO_EDITOR_CLIP_LIMIT");
      const id = context.id();
      assertNoOverlap(document.clips, { id, trackId: track.id, start, duration });
      document.clips.push({
        id,
        kind: "media",
        trackId: track.id,
        assetId: asset.id,
        start,
        duration,
        inPoint,
        opacity: 1,
        volume: 1,
        muted: false,
      });
      return finish(document, context, `Add ${asset.name}`);
    }
    case "move_clip": {
      const clip = clipById(document, operation.clipId);
      const track = trackById(document, operation.trackId ?? clip.trackId);
      if ((clip.kind === "title" || clip.kind === "shape") && track.kind !== "title")
        fail("VIDEO_EDITOR_TRACK_KIND");
      if (clip.kind === "media" && !accepts(track, assetFor(document, clip.assetId)))
        fail("VIDEO_EDITOR_TRACK_KIND");
      const start = checkTime(operation.start, "VIDEO_EDITOR_TIME") ?? clip.start;
      if (start + clip.duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
      assertNoOverlap(document.clips, {
        id: clip.id,
        trackId: track.id,
        start,
        duration: clip.duration,
      });
      if (clip.trackId === track.id && clip.start === start) return unchanged(input);
      clip.trackId = track.id;
      clip.start = start;
      return finish(document, context, `Move clip on ${track.name}`);
    }
    case "trim_clip": {
      const clip = clipById(document, operation.clipId);
      const inPoint = checkTime(operation.inPoint, "VIDEO_EDITOR_TIME") ?? clip.inPoint;
      const duration = checkTime(operation.duration, "VIDEO_EDITOR_TIME") ?? clip.duration;
      if (duration < 0.02) fail("VIDEO_EDITOR_TIME");
      if (clip.kind !== "media" && inPoint !== 0) fail("VIDEO_EDITOR_MEDIA_RANGE");
      if (clip.start + duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
      const next = { ...clip, inPoint, duration } as VideoClip;
      validateAssetLink(document, next);
      assertNoOverlap(document.clips, {
        id: clip.id,
        trackId: clip.trackId,
        start: clip.start,
        duration,
      });
      if (clip.inPoint === inPoint && clip.duration === duration) return unchanged(input);
      document.clips = document.clips.map((candidate) =>
        candidate.id === clip.id ? next : candidate,
      );
      return finish(document, context, `Trim ${duration.toFixed(2)}s clip`);
    }
    case "split_clip": {
      const clip = clipById(document, operation.clipId);
      const at = checkTime(operation.at, "VIDEO_EDITOR_TIME") ?? clip.start;
      const leftDuration = roundTime(at - clip.start);
      if (leftDuration < 0.05 || clip.duration - leftDuration < 0.05)
        fail("VIDEO_EDITOR_SPLIT_RANGE");
      if (document.clips.length >= VIDEO_EDITOR_MAX_CLIPS) fail("VIDEO_EDITOR_CLIP_LIMIT");
      let right = {
        ...clip,
        id: context.id(),
        start: at,
        duration: roundTime(clip.duration - leftDuration),
        inPoint:
          clip.kind === "media"
            ? roundTime(clip.inPoint + sourceSpan({ duration: leftDuration, speed: clip.speed }))
            : clip.inPoint,
      } as VideoClip;
      clip.duration = leftDuration;
      let left: VideoClip = clip;
      for (const feature of features) {
        const hooked = feature.hooks?.splitClip?.({ left, right, offset: leftDuration });
        if (hooked) ({ left, right } = hooked);
      }
      document.clips = document.clips.map((candidate) =>
        candidate.id === left.id ? left : candidate,
      );
      document.clips.push(right);
      return finish(document, context, "Split clip");
    }
    case "remove_clip": {
      const clip = clipById(document, operation.clipId);
      document.clips = document.clips.filter((candidate) => candidate.id !== clip.id);
      return finish(document, context, "Remove clip");
    }
    case "add_title": {
      const track = operation.trackId
        ? trackById(document, operation.trackId)
        : document.tracks.find((candidate) => candidate.kind === "title");
      if (!track || track.kind !== "title") fail("VIDEO_EDITOR_TRACK_KIND");
      const start = checkTime(operation.start, "VIDEO_EDITOR_TIME") ?? 0;
      const duration = checkTime(operation.duration, "VIDEO_EDITOR_TIME") ?? 3;
      if (duration < 0.02 || start + duration > VIDEO_EDITOR_MAX_DURATION)
        fail("VIDEO_EDITOR_TIME");
      if (document.clips.length >= VIDEO_EDITOR_MAX_CLIPS) fail("VIDEO_EDITOR_CLIP_LIMIT");
      const id = context.id();
      assertNoOverlap(document.clips, { id, trackId: track.id, start, duration });
      document.clips.push({
        id,
        kind: "title",
        trackId: track.id,
        title: {
          text: operation.text,
          fontSize: operation.fontSize ?? 64,
          color: operation.color ?? "#ffffff",
          background: operation.background ?? "#000000",
          position: operation.position ?? "bottom",
        },
        start,
        duration,
        inPoint: 0,
        opacity: 1,
        volume: 0,
        muted: true,
      });
      return finish(document, context, `Add title "${operation.text.slice(0, 40)}"`);
    }
    case "set_title": {
      const clip = clipById(document, operation.clipId);
      if (clip.kind !== "title") fail("VIDEO_EDITOR_CLIP_KIND");
      if (
        operation.text === undefined &&
        operation.fontSize === undefined &&
        operation.color === undefined &&
        operation.background === undefined &&
        operation.position === undefined
      )
        return unchanged(input);
      const nextTitle = {
        text: operation.text ?? clip.title.text,
        fontSize: operation.fontSize ?? clip.title.fontSize,
        color: operation.color ?? clip.title.color,
        background: operation.background ?? clip.title.background,
        position: operation.position ?? clip.title.position,
      };
      if (
        nextTitle.text === clip.title.text &&
        nextTitle.fontSize === clip.title.fontSize &&
        nextTitle.color === clip.title.color &&
        nextTitle.background === clip.title.background &&
        nextTitle.position === clip.title.position
      )
        return unchanged(input);
      // Stream E: keep the optional style fields (font, outline, animation ...) that set_title
      // does not own; replacing the whole object used to drop them on every text edit.
      clip.title = { ...clip.title, ...nextTitle };
      return finish(document, context, "Change title");
    }
    case "set_clip": {
      const clip = clipById(document, operation.clipId);
      if (
        operation.opacity === undefined &&
        operation.volume === undefined &&
        operation.muted === undefined
      )
        return unchanged(input);
      if (
        clip.kind !== "media" &&
        (operation.volume !== undefined || operation.muted !== undefined)
      )
        fail("VIDEO_EDITOR_CLIP_KIND");
      if (
        (operation.opacity === undefined || operation.opacity === clip.opacity) &&
        (operation.volume === undefined || operation.volume === clip.volume) &&
        (operation.muted === undefined || operation.muted === clip.muted)
      )
        return unchanged(input);
      if (operation.opacity !== undefined) clip.opacity = operation.opacity;
      if (operation.volume !== undefined) clip.volume = operation.volume;
      if (operation.muted !== undefined) clip.muted = operation.muted;
      return finish(document, context, "Change clip appearance");
    }
    case "set_track": {
      const track = trackById(document, operation.trackId);
      if (
        operation.name === undefined &&
        operation.muted === undefined &&
        operation.hidden === undefined
      )
        return unchanged(input);
      if (
        (operation.name === undefined || operation.name === track.name) &&
        (operation.muted === undefined || operation.muted === track.muted) &&
        (operation.hidden === undefined || operation.hidden === track.hidden)
      )
        return unchanged(input);
      if (operation.name !== undefined) track.name = operation.name;
      if (operation.muted !== undefined) track.muted = operation.muted;
      if (operation.hidden !== undefined) track.hidden = operation.hidden;
      return finish(document, context, `Change track ${track.name}`);
    }
    case "set_document": {
      if (
        operation.title === undefined &&
        operation.width === undefined &&
        operation.height === undefined &&
        operation.fps === undefined &&
        operation.background === undefined
      )
        return unchanged(input);
      if (
        (operation.title === undefined || operation.title === document.title) &&
        (operation.width === undefined || operation.width === document.width) &&
        (operation.height === undefined || operation.height === document.height) &&
        (operation.fps === undefined || operation.fps === document.fps) &&
        (operation.background === undefined || operation.background === document.background)
      )
        return unchanged(input);
      if (operation.title !== undefined) document.title = operation.title;
      if (operation.width !== undefined) document.width = operation.width;
      if (operation.height !== undefined) document.height = operation.height;
      if (operation.fps !== undefined) document.fps = operation.fps;
      if (operation.background !== undefined) document.background = operation.background;
      return finish(document, context, "Change project settings");
    }
    case "remove_silences":
      return removeSilences(input, operation, context, (current, child) =>
        applyEditorOperation(current, child, context, features),
      );
  }
  return applyFeatureOperation(input, operation, context, features);
}

function applyFeatureOperation(
  input: EditorDocument,
  operation: unknown,
  context: EditContext,
  features: readonly EditorFeature[],
): EditResult {
  const type = (operation as { type?: unknown }).type;
  let owner: EditorFeature["operations"][number] | undefined;
  for (const feature of features) {
    owner = feature.operations.find((candidate) => candidate.type === type);
    if (owner) break;
  }
  if (!owner) fail("VIDEO_EDITOR_OPERATION_UNKNOWN");
  const edit = owner.apply(input, operation, context);
  if (!edit) return unchanged(input);
  return finishEdit(edit.document, context, edit.label, features, input);
}

export function validateEditorDocument(
  document: EditorDocument,
  features: readonly EditorFeature[] = EDITOR_FEATURES,
): void {
  if (!editorDocumentSchema.safeParse(document).success) fail("VIDEO_EDITOR_DOCUMENT_INVALID");
  if (document.assets.length > VIDEO_EDITOR_MAX_ASSETS) fail("VIDEO_EDITOR_ASSET_LIMIT");
  if (document.clips.length > VIDEO_EDITOR_MAX_CLIPS) fail("VIDEO_EDITOR_CLIP_LIMIT");
  const assetIds = new Set<string>();
  for (const asset of document.assets) {
    if (assetIds.has(asset.id)) fail("VIDEO_EDITOR_DUPLICATE_ASSET");
    assetIds.add(asset.id);
  }
  const trackIds = new Set<string>();
  for (const track of document.tracks) {
    if (trackIds.has(track.id)) fail("VIDEO_EDITOR_DUPLICATE_TRACK");
    trackIds.add(track.id);
  }
  const ids = new Set<string>();
  for (const clip of document.clips) {
    if (ids.has(clip.id)) fail("VIDEO_EDITOR_DUPLICATE_CLIP");
    ids.add(clip.id);
    if (clip.start + clip.duration > VIDEO_EDITOR_MAX_DURATION + 0.001) fail("VIDEO_EDITOR_TIME");
    validateAssetLink(document, clip);
    assertNoOverlap(document.clips, clip);
  }
  validateFeatures(document, features);
}

export function effectiveExportStatus(job: ExportJob, now: number): ExportJobStatus {
  if (job.status !== "rendering") return job.status;
  const updated = Date.parse(job.updatedAt);
  if (!Number.isFinite(updated) || now - updated > VIDEO_EDITOR_EXPORT_STALE_MS) return "unknown";
  return "rendering";
}
