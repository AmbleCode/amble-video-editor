import { z } from "zod";
import { fail, identifier, ranged, rangedDefault, type NumberRange } from "./common";
import { defineFeatureOperation, type EditorFeature } from "./types";
import { definedEntries, editClip, requireMedia, withField } from "./visual-ops";

// Stream C1 owns this file: transform, crop and fit.
// Units: x/y are fractions of the canvas width/height measured from the centre
// (so a project resize keeps the layout); rotation is degrees clockwise. For media clips
// anchorX/anchorY are fractions of the fitted picture; for title and shape clips they are
// fractions of the canvas, because those clips are drawn as a full-canvas layer.

export const TRANSFORM_RANGES = {
  x: [-2, 2],
  y: [-2, 2],
  scale: [0.01, 20],
  rotation: [-360, 360],
  anchorX: [0, 1],
  anchorY: [0, 1],
} as const satisfies Record<string, NumberRange>;
export const CROP_RANGE = [0, 0.95] as const satisfies NumberRange;
export const FIT_MODES = ["contain", "cover", "stretch"] as const;
export type FitMode = (typeof FIT_MODES)[number];

/** Picture-in-picture placements and the ranges their size and margin may take. */
export const PIP_POSITIONS = [
  "top-left",
  "top-center",
  "top-right",
  "center-left",
  "center",
  "center-right",
  "bottom-left",
  "bottom-center",
  "bottom-right",
] as const;
export type PipPosition = (typeof PIP_POSITIONS)[number];
export const PIP_RANGES = {
  scale: [0.05, 1],
  margin: [0, 0.25],
} as const satisfies Record<string, NumberRange>;
export const PIP_DEFAULT_SCALE = 0.3;
export const PIP_DEFAULT_MARGIN = 0.03;

export const transformSchema = z
  .strictObject({
    x: rangedDefault(TRANSFORM_RANGES.x, 0),
    y: rangedDefault(TRANSFORM_RANGES.y, 0),
    scale: rangedDefault(TRANSFORM_RANGES.scale, 1),
    rotation: rangedDefault(TRANSFORM_RANGES.rotation, 0),
    anchorX: rangedDefault(TRANSFORM_RANGES.anchorX, 0.5),
    anchorY: rangedDefault(TRANSFORM_RANGES.anchorY, 0.5),
    flipH: z.boolean().default(false),
    flipV: z.boolean().default(false),
  })
  .strict();
export type ClipTransform = z.infer<typeof transformSchema>;

export const cropSchema = z
  .strictObject({
    l: rangedDefault(CROP_RANGE, 0),
    t: rangedDefault(CROP_RANGE, 0),
    r: rangedDefault(CROP_RANGE, 0),
    b: rangedDefault(CROP_RANGE, 0),
  })
  .strict();
export type ClipCrop = z.infer<typeof cropSchema>;

export const DEFAULT_TRANSFORM: ClipTransform = transformSchema.parse({});
export const DEFAULT_CROP: ClipCrop = cropSchema.parse({});

/** Fields added to every clip kind. */
export const transformVisualShape = { transform: transformSchema.optional() };
/** Fields added to media clips only. */
export const transformMediaShape = {
  crop: cropSchema.optional(),
  fit: z.enum(FIT_MODES).optional(),
};

export function resolveTransform(clip: { transform?: ClipTransform | undefined }): ClipTransform {
  return clip.transform ?? DEFAULT_TRANSFORM;
}
export function resolveCrop(clip: { crop?: ClipCrop | undefined }): ClipCrop {
  return clip.crop ?? DEFAULT_CROP;
}
export function resolveFit(clip: { fit?: FitMode | undefined }): FitMode {
  return clip.fit ?? "contain";
}

/**
 * Transform that places a clip as a picture-in-picture at `scale` of the canvas in one of
 * nine placements. Rotation and flips are cleared; the anchor returns to the centre.
 */
export function pipTransform(
  position: PipPosition,
  scale: number = PIP_DEFAULT_SCALE,
  margin: number = PIP_DEFAULT_MARGIN,
): ClipTransform {
  const reach = Math.max(0, 0.5 - scale / 2 - margin);
  const horizontal = position.endsWith("left") ? -1 : position.endsWith("right") ? 1 : 0;
  const vertical = position.startsWith("top") ? -1 : position.startsWith("bottom") ? 1 : 0;
  return {
    ...DEFAULT_TRANSFORM,
    x: Math.round(horizontal * reach * 10_000) / 10_000,
    y: Math.round(vertical * reach * 10_000) / 10_000,
    scale,
  };
}

const transformPatch = z
  .strictObject({
    x: ranged(TRANSFORM_RANGES.x).optional(),
    y: ranged(TRANSFORM_RANGES.y).optional(),
    scale: ranged(TRANSFORM_RANGES.scale).optional(),
    rotation: ranged(TRANSFORM_RANGES.rotation).optional(),
    anchorX: ranged(TRANSFORM_RANGES.anchorX).optional(),
    anchorY: ranged(TRANSFORM_RANGES.anchorY).optional(),
    flipH: z.boolean().optional(),
    flipV: z.boolean().optional(),
  })
  .strict();
const cropPatch = z
  .strictObject({
    l: ranged(CROP_RANGE).optional(),
    t: ranged(CROP_RANGE).optional(),
    r: ranged(CROP_RANGE).optional(),
    b: ranged(CROP_RANGE).optional(),
  })
  .strict();

function rejectAdjustment(kind: string): void {
  // Adjustment layers act on the picture beneath them; they have no position of their own.
  if (kind === "adjustment") fail("VIDEO_EDITOR_CLIP_KIND");
}

const setTransform = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_clip_transform"),
      clipId: identifier,
      transform: transformPatch,
    })
    .strict(),
  (document, operation) => {
    const patch = definedEntries(operation.transform);
    if (Object.keys(patch).length === 0) fail("VIDEO_EDITOR_VISUAL_EMPTY");
    return editClip(document, operation.clipId, "Transform clip", (clip) => {
      rejectAdjustment(clip.kind);
      const next: ClipTransform = { ...resolveTransform(clip), ...patch };
      return withField(clip, "transform", next, DEFAULT_TRANSFORM);
    });
  },
);

const setCrop = defineFeatureOperation(
  z
    .strictObject({ type: z.literal("set_clip_crop"), clipId: identifier, crop: cropPatch })
    .strict(),
  (document, operation) => {
    const patch = definedEntries(operation.crop);
    if (Object.keys(patch).length === 0) fail("VIDEO_EDITOR_VISUAL_EMPTY");
    return editClip(document, operation.clipId, "Crop clip", (clip) => {
      requireMedia(clip);
      const next: ClipCrop = { ...resolveCrop(clip as { crop?: ClipCrop }), ...patch };
      return withField(clip, "crop", next, DEFAULT_CROP);
    });
  },
);

const setFit = defineFeatureOperation(
  z
    .strictObject({ type: z.literal("set_clip_fit"), clipId: identifier, fit: z.enum(FIT_MODES) })
    .strict(),
  (document, operation) =>
    editClip(document, operation.clipId, `Fit clip (${operation.fit})`, (clip) => {
      requireMedia(clip);
      return withField(clip, "fit", operation.fit, "contain");
    }),
);

const flipClip = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("flip_clip"),
      clipId: identifier,
      axis: z.enum(["horizontal", "vertical"]),
    })
    .strict(),
  (document, operation) =>
    editClip(document, operation.clipId, "Flip clip", (clip) => {
      rejectAdjustment(clip.kind);
      const current = resolveTransform(clip);
      const next: ClipTransform =
        operation.axis === "horizontal"
          ? { ...current, flipH: !current.flipH }
          : { ...current, flipV: !current.flipV };
      return withField(clip, "transform", next, DEFAULT_TRANSFORM);
    }),
);

const applyPip = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("apply_pip_preset"),
      clipId: identifier,
      position: z.enum(PIP_POSITIONS),
      scale: ranged(PIP_RANGES.scale).optional(),
      margin: ranged(PIP_RANGES.margin).optional(),
    })
    .strict(),
  (document, operation) =>
    editClip(document, operation.clipId, "Picture in picture", (clip) => {
      rejectAdjustment(clip.kind);
      const next = pipTransform(operation.position, operation.scale, operation.margin);
      return withField(clip, "transform", next, DEFAULT_TRANSFORM);
    }),
);

const resetTransform = defineFeatureOperation(
  z.strictObject({ type: z.literal("reset_clip_transform"), clipId: identifier }).strict(),
  (document, operation) =>
    editClip(document, operation.clipId, "Reset transform", (clip) => {
      let next = withField(clip, "transform", undefined, DEFAULT_TRANSFORM);
      next = withField(next, "crop", undefined, DEFAULT_CROP);
      return withField(next, "fit", undefined, "contain");
    }),
);

export const transformFeature = {
  id: "transform",
  title: "Transform, crop and fit",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [setTransform, setCrop, setFit, flipClip, applyPip, resetTransform] as const,
  validators: [
    (document) => {
      for (const clip of document.clips) {
        if (clip.kind !== "media" || !clip.crop) continue;
        if (clip.crop.l + clip.crop.r > CROP_RANGE[1] || clip.crop.t + clip.crop.b > CROP_RANGE[1])
          fail("VIDEO_EDITOR_CROP_RANGE");
      }
    },
  ],
  capabilities: {
    enums: { fitModes: FIT_MODES, pipPositions: PIP_POSITIONS },
    ranges: {
      "transform.x": TRANSFORM_RANGES.x,
      "transform.y": TRANSFORM_RANGES.y,
      "transform.scale": TRANSFORM_RANGES.scale,
      "transform.rotation": TRANSFORM_RANGES.rotation,
      "transform.anchorX": TRANSFORM_RANGES.anchorX,
      "transform.anchorY": TRANSFORM_RANGES.anchorY,
      "crop.edge": CROP_RANGE,
      "pip.scale": PIP_RANGES.scale,
      "pip.margin": PIP_RANGES.margin,
    },
  },
  agentNotes: [
    "set_clip_transform {clipId, transform:{x,y,scale,rotation,anchorX,anchorY,flipH,flipV}} changes only the fields you pass: x/y are fractions of the canvas width/height from the centre, scale multiplies the size about the anchor, rotation is degrees clockwise (ranges in get_video_capabilities).",
    "set_clip_crop {clipId, crop:{l,t,r,b}} trims fractions off each edge of a media clip (a pair may not total more than 0.95); set_clip_fit {clipId, fit} chooses contain, cover or stretch for a media clip.",
    "flip_clip {clipId, axis} mirrors a clip; apply_pip_preset {clipId, position, scale?, margin?} places it in one of nine picture-in-picture slots; reset_clip_transform {clipId} clears transform, crop and fit. Title and shape clips take transform too (their layer moves as a whole); adjustment layers do not.",
  ],
} satisfies EditorFeature;
