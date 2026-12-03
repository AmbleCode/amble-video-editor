import { z } from "zod";
import {
  CORE_OPERATION_TYPES,
  VIDEO_EDITOR_MAX_ASSETS,
  VIDEO_EDITOR_MAX_CLIPS,
  VIDEO_EDITOR_MAX_DURATION,
  VIDEO_EDITOR_MAX_EXPORT_SECONDS,
  VIDEO_EDITOR_MAX_HISTORY,
  VIDEO_EDITOR_MAX_IMPORT_BYTES,
  VIDEO_EDITOR_MAX_TRACKS,
  VIDEO_EDITOR_SCHEMA_VERSION,
  singleEditorOperationSchema,
  videoClipSchema,
} from "./editor";
import { CAPTION_MAX_CLIP_SECONDS, CAPTION_MODEL } from "./captions";
import { EXPORT_LIMITS, EXPORT_PRESETS } from "./export-options";
import { EDITOR_FEATURES } from "./features";
import { MAX_SILENCE_SPANS, MIN_SILENCE_PIECE } from "./features/silence-ops";
import type { EditorFeature } from "./features/types";

const rangeSchema = z.tuple([z.number(), z.number()]);

export const videoCapabilitiesSchema = z
  .strictObject({
    schemaVersion: z.number().int(),
    limits: z.record(z.string(), z.number()),
    clipKinds: z.array(z.string()),
    trackKinds: z.array(z.string()),
    /** Every `type` accepted by apply_video_edit, plus "batch". */
    operations: z.array(z.string()),
    features: z.array(
      z
        .strictObject({
          id: z.string(),
          title: z.string(),
          status: z
            .strictObject({
              schema: z.boolean(),
              operations: z.boolean(),
              render: z.boolean(),
              ui: z.boolean(),
            })
            .strict(),
          operations: z.array(z.string()),
        })
        .strict(),
    ),
    enums: z.record(z.string(), z.array(z.string())),
    ranges: z.record(z.string(), rangeSchema),
    /** Per-feature guidance for apply_video_edit, moved out of its size-bounded description. */
    notes: z.array(z.string()),
    /** The JSON Schema of the one operation asked for, when `operation` was supplied. */
    operationSchema: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type VideoCapabilities = z.infer<typeof videoCapabilitiesSchema>;

/** Core enums and ranges. Feature-owned ones come from each feature's `capabilities`. */
const CORE_ENUMS: Record<string, readonly string[]> = {
  assetKinds: ["video", "audio", "image"],
  trackKinds: ["video", "audio", "title"],
  titlePositions: ["top", "middle", "bottom"],
  exportFormats: ["webm", "mp4"],
  exportPresets: EXPORT_PRESETS.map((preset) => preset.id),
  // Speech models the panel can run locally (an agent cannot start recognition; see get_caption_status).
  localCaptionModels: [CAPTION_MODEL.id],
  // start_video_export fields; `range` renders only {in, out} seconds of the project.
  exportOptions: ["preset", "width", "height", "fps", "videoBitrate", "audioBitrate", "range"],
};
const CORE_RANGES: Record<string, readonly [number, number]> = {
  "clip.opacity": [0, 1],
  "clip.volume": [0, 2],
  "clip.duration": [0.02, VIDEO_EDITOR_MAX_DURATION],
  "document.width": [160, 7680],
  "document.height": [160, 4320],
  "document.fps": [1, 60],
  "title.fontSize": [8, 400],
  "silence.spans": [1, MAX_SILENCE_SPANS],
  "silence.minSpanSeconds": [MIN_SILENCE_PIECE, VIDEO_EDITOR_MAX_DURATION],
  "captions.clipSeconds": [0.3, CAPTION_MAX_CLIP_SECONDS],
  "export.rangeSeconds": [EXPORT_LIMITS.minRangeSeconds, VIDEO_EDITOR_MAX_EXPORT_SECONDS],
};

/** What this editor can do right now. Read-only; derived from the feature registry. */
export function buildVideoCapabilities(
  features: readonly EditorFeature[] = EDITOR_FEATURES,
): VideoCapabilities {
  const enums: Record<string, string[]> = {};
  const ranges: Record<string, [number, number]> = {};
  for (const [name, values] of Object.entries(CORE_ENUMS)) enums[name] = [...values];
  for (const [name, range] of Object.entries(CORE_RANGES)) ranges[name] = [range[0], range[1]];
  for (const feature of features) {
    for (const [name, values] of Object.entries(feature.capabilities.enums)) {
      enums[name] = [...values];
    }
    for (const [name, range] of Object.entries(feature.capabilities.ranges)) {
      ranges[name] = [range[0], range[1]];
    }
  }
  const featureOperations = features.flatMap((feature) =>
    feature.operations.map((operation) => operation.type),
  );
  return {
    schemaVersion: VIDEO_EDITOR_SCHEMA_VERSION,
    limits: {
      assets: VIDEO_EDITOR_MAX_ASSETS,
      clips: VIDEO_EDITOR_MAX_CLIPS,
      tracks: VIDEO_EDITOR_MAX_TRACKS,
      history: VIDEO_EDITOR_MAX_HISTORY,
      durationSeconds: VIDEO_EDITOR_MAX_DURATION,
      exportSeconds: VIDEO_EDITOR_MAX_EXPORT_SECONDS,
      importBytes: VIDEO_EDITOR_MAX_IMPORT_BYTES,
    },
    clipKinds: videoClipSchema.options.map((option) => option.shape.kind.value),
    trackKinds: [...CORE_ENUMS.trackKinds!],
    operations: [...CORE_OPERATION_TYPES, ...featureOperations, "batch"],
    features: features.map((feature) => ({
      id: feature.id,
      title: feature.title,
      status: { ...feature.status },
      operations: feature.operations.map((operation) => operation.type),
    })),
    enums,
    ranges,
    notes: features.flatMap((feature) => feature.agentNotes),
  };
}

/**
 * apply_video_edit's full operation schema is far larger than the host's discovery bound, so
 * agents read one operation's schema on demand. `batch` wraps single operations.
 */
export function operationJsonSchema(type: string): Record<string, unknown> | null {
  if (type === "batch")
    return {
      type: "object",
      properties: {
        type: { const: "batch" },
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: { $ref: "single operation" },
        },
      },
      required: ["type", "operations"],
      description: "Apply 1-20 single operations as one undo step. Read each type's own schema.",
    };
  const option = singleEditorOperationSchema.options.find(
    (candidate) => candidate.shape.type.value === type,
  );
  return option ? (z.toJSONSchema(option, { io: "input" }) as Record<string, unknown>) : null;
}
