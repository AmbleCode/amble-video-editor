import { z } from "zod";
import { fail, hexColor, identifier, ranged, rangedDefault, type NumberRange } from "./common";
import { defineFeatureOperation, type EditorFeature } from "./types";
import { definedEntries, editClip, requireMedia, withField } from "./visual-ops";

// Stream C1 owns this file: blend mode, mask and chroma key.

export const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
  "add",
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];
export const MASK_SHAPES = ["rectangle", "rounded", "ellipse"] as const;
export type MaskShape = (typeof MASK_SHAPES)[number];
export const COMPOSITE_RANGES = {
  maskPosition: [0, 1],
  maskSize: [0.01, 2],
  maskRotation: [-360, 360],
  maskFeather: [0, 1],
  maskRadius: [0, 1],
  chromaSimilarity: [0, 1],
  chromaSmoothness: [0, 1],
  chromaSpill: [0, 1],
} as const satisfies Record<string, NumberRange>;

/**
 * Mask geometry is in fractions of the clip's own frame (the picture for media, the whole
 * canvas for titles, shapes and adjustment layers): x/y is the centre, width/height the
 * size, feather the soft edge as a fraction of the smaller side, cornerRadius 1 = pill.
 */
export const maskSchema = z
  .strictObject({
    shape: z.enum(MASK_SHAPES).default("rectangle"),
    x: rangedDefault(COMPOSITE_RANGES.maskPosition, 0.5),
    y: rangedDefault(COMPOSITE_RANGES.maskPosition, 0.5),
    width: rangedDefault(COMPOSITE_RANGES.maskSize, 1),
    height: rangedDefault(COMPOSITE_RANGES.maskSize, 1),
    rotation: rangedDefault(COMPOSITE_RANGES.maskRotation, 0),
    feather: rangedDefault(COMPOSITE_RANGES.maskFeather, 0),
    cornerRadius: rangedDefault(COMPOSITE_RANGES.maskRadius, 0),
    invert: z.boolean().default(false),
  })
  .strict();
export type ClipMask = z.infer<typeof maskSchema>;
export const DEFAULT_MASK: ClipMask = maskSchema.parse({});
/** What the panel's "Add mask" button stores: a soft-edged ellipse inside the frame. */
export const STARTER_MASK: ClipMask = {
  ...DEFAULT_MASK,
  shape: "ellipse",
  width: 0.8,
  height: 0.8,
};

export const chromaKeySchema = z
  .strictObject({
    enabled: z.boolean().default(true),
    color: hexColor.default("#00ff00"),
    similarity: rangedDefault(COMPOSITE_RANGES.chromaSimilarity, 0.4),
    smoothness: rangedDefault(COMPOSITE_RANGES.chromaSmoothness, 0.1),
    spill: rangedDefault(COMPOSITE_RANGES.chromaSpill, 0),
  })
  .strict();
export type ClipChromaKey = z.infer<typeof chromaKeySchema>;
export const DEFAULT_CHROMA_KEY: ClipChromaKey = chromaKeySchema.parse({});

export const compositeVisualShape = {
  blendMode: z.enum(BLEND_MODES).optional(),
  mask: maskSchema.optional(),
};
export const compositeMediaShape = { chromaKey: chromaKeySchema.optional() };

export function resolveBlendMode(clip: { blendMode?: BlendMode | undefined }): BlendMode {
  return clip.blendMode ?? "normal";
}
export function resolveMask(clip: { mask?: ClipMask | undefined }): ClipMask | null {
  return clip.mask ?? null;
}
export function resolveChromaKey(clip: {
  chromaKey?: ClipChromaKey | undefined;
}): ClipChromaKey | null {
  return clip.chromaKey ?? null;
}

const maskPatch = z
  .strictObject({
    shape: z.enum(MASK_SHAPES).optional(),
    x: ranged(COMPOSITE_RANGES.maskPosition).optional(),
    y: ranged(COMPOSITE_RANGES.maskPosition).optional(),
    width: ranged(COMPOSITE_RANGES.maskSize).optional(),
    height: ranged(COMPOSITE_RANGES.maskSize).optional(),
    rotation: ranged(COMPOSITE_RANGES.maskRotation).optional(),
    feather: ranged(COMPOSITE_RANGES.maskFeather).optional(),
    cornerRadius: ranged(COMPOSITE_RANGES.maskRadius).optional(),
    invert: z.boolean().optional(),
  })
  .strict();
const chromaPatch = z
  .strictObject({
    enabled: z.boolean().optional(),
    color: hexColor.optional(),
    similarity: ranged(COMPOSITE_RANGES.chromaSimilarity).optional(),
    smoothness: ranged(COMPOSITE_RANGES.chromaSmoothness).optional(),
    spill: ranged(COMPOSITE_RANGES.chromaSpill).optional(),
  })
  .strict();

const setBlend = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_clip_blend"),
      clipId: identifier,
      blendMode: z.enum(BLEND_MODES),
    })
    .strict(),
  (document, operation) =>
    editClip(document, operation.clipId, `Blend: ${operation.blendMode}`, (clip) =>
      withField(clip, "blendMode", operation.blendMode, "normal"),
    ),
);

const setMask = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_clip_mask"),
      clipId: identifier,
      /** null removes the mask. Omitted fields keep their value (or the default for a new mask). */
      mask: maskPatch.nullable(),
    })
    .strict(),
  (document, operation) =>
    editClip(document, operation.clipId, "Edit mask", (clip) => {
      if (operation.mask === null) return withField(clip, "mask", undefined, undefined);
      const patch = definedEntries(operation.mask);
      if (Object.keys(patch).length === 0) fail("VIDEO_EDITOR_VISUAL_EMPTY");
      const next: ClipMask = { ...(clip.mask ?? DEFAULT_MASK), ...patch };
      // A full-frame, hard, non-inverted rectangle hides nothing, so it is stored as "no mask".
      return withField(clip, "mask", next, DEFAULT_MASK);
    }),
);

const setChromaKey = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_clip_chroma_key"),
      clipId: identifier,
      /** null removes the key. An empty object turns on the default green key. */
      chromaKey: chromaPatch.nullable(),
    })
    .strict(),
  (document, operation) =>
    editClip(document, operation.clipId, "Edit chroma key", (clip) => {
      requireMedia(clip);
      if (operation.chromaKey === null) return withField(clip, "chromaKey", undefined, undefined);
      const current = (clip as { chromaKey?: ClipChromaKey }).chromaKey ?? DEFAULT_CHROMA_KEY;
      const next: ClipChromaKey = { ...current, ...definedEntries(operation.chromaKey) };
      return withField(clip, "chromaKey", next, undefined);
    }),
);

export const compositeFeature = {
  id: "composite",
  title: "Blend mode, mask and chroma key",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [setBlend, setMask, setChromaKey] as const,
  validators: [],
  capabilities: {
    enums: {
      blendModes: BLEND_MODES,
      maskShapes: MASK_SHAPES,
      /** Drawn with canvas compositing. Every mode is, in Chromium-based clients. */
      blendModesCanvas: BLEND_MODES,
      /** Drawn per pixel when a client's canvas lacks the operation. Every mode is. */
      blendModesPixelFallback: BLEND_MODES,
    },
    ranges: {
      "mask.position": COMPOSITE_RANGES.maskPosition,
      "mask.size": COMPOSITE_RANGES.maskSize,
      "mask.rotation": COMPOSITE_RANGES.maskRotation,
      "mask.feather": COMPOSITE_RANGES.maskFeather,
      "mask.cornerRadius": COMPOSITE_RANGES.maskRadius,
      "chromaKey.similarity": COMPOSITE_RANGES.chromaSimilarity,
      "chromaKey.smoothness": COMPOSITE_RANGES.chromaSmoothness,
      "chromaKey.spill": COMPOSITE_RANGES.chromaSpill,
    },
  },
  agentNotes: [
    "set_clip_blend {clipId, blendMode} sets how a clip composites over the tracks beneath (normal, multiply, screen, overlay, darken, lighten, color-dodge, color-burn, hard-light, soft-light, difference, exclusion, hue, saturation, color, luminosity, add).",
    "set_clip_mask {clipId, mask:{shape,x,y,width,height,rotation,feather,cornerRadius,invert}|null} masks a clip with a rectangle, rounded rectangle or ellipse (x/y/width/height are fractions of the clip's frame; null removes it); set_clip_chroma_key {clipId, chromaKey:{enabled,color,similarity,smoothness,spill}|null} keys out a colour from a media clip. On an adjustment layer, filters, colour, mask, opacity and blend apply to everything composited beneath it.",
  ],
} satisfies EditorFeature;
