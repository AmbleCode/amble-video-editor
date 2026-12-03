import { z } from "zod";
import {
  BUILTIN_LUTS,
  LUT_MAX_SIZE,
  LUT_MIN_SIZE,
  isIdentityCurve,
  lutBase64Length,
} from "../color-math";
import { fail, identifier, ranged, rangedDefault, type NumberRange } from "./common";
import { defineFeatureOperation, type EditorFeature } from "./types";
import { definedEntries, editClip, withField } from "./visual-ops";

// Stream C1 owns this file: colour grading. Neutral values: 0 for offsets, 1 for
// gamma and gain. `{}` means "ungraded".

export const COLOR_RANGES = {
  temperature: [-1, 1],
  tint: [-1, 1],
  exposure: [-2, 2],
  highlights: [-1, 1],
  shadows: [-1, 1],
  lift: [-1, 1],
  gamma: [0.1, 4],
  gain: [0, 4],
  hslAdjust: [-1, 1],
  lutIntensity: [0, 1],
} as const satisfies Record<string, NumberRange>;
export const HSL_BANDS = [
  "red",
  "orange",
  "yellow",
  "green",
  "aqua",
  "blue",
  "purple",
  "magenta",
] as const;
export const MAX_CURVE_POINTS = 16;
export const CURVE_CHANNELS = ["master", "r", "g", "b"] as const;
export type CurveChannel = (typeof CURVE_CHANNELS)[number];

function wheel(range: NumberRange, neutral: number) {
  return z
    .strictObject({
      r: rangedDefault(range, neutral),
      g: rangedDefault(range, neutral),
      b: rangedDefault(range, neutral),
    })
    .strict()
    .default({ r: neutral, g: neutral, b: neutral });
}
function wheelPatch(range: NumberRange) {
  return z
    .strictObject({
      r: ranged(range).optional(),
      g: ranged(range).optional(),
      b: ranged(range).optional(),
    })
    .strict();
}

const curve = z
  .array(z.strictObject({ x: ranged([0, 1]), y: ranged([0, 1]) }).strict())
  .min(2)
  .max(MAX_CURVE_POINTS);

const hslEntry = z
  .strictObject({
    band: z.enum(HSL_BANDS),
    hue: rangedDefault(COLOR_RANGES.hslAdjust, 0),
    saturation: rangedDefault(COLOR_RANGES.hslAdjust, 0),
    luminance: rangedDefault(COLOR_RANGES.hslAdjust, 0),
  })
  .strict();

/**
 * A 3D LUT. A built-in one is just an `id` (see BUILTIN_LUTS); an imported `.cube` carries
 * its table: `size` points per axis (at most 17) and `data`, size^3 RGB triples as 8-bit
 * values in base64, red varying fastest. The table lives in the project so exports and
 * other machines render the same grade.
 */
export const lutSchema = z
  .strictObject({
    id: identifier,
    intensity: rangedDefault(COLOR_RANGES.lutIntensity, 1),
    name: z.string().min(1).max(80).optional(),
    size: z.number().int().min(LUT_MIN_SIZE).max(LUT_MAX_SIZE).optional(),
    data: z.string().max(lutBase64Length(LUT_MAX_SIZE)).optional(),
  })
  .strict();
export type ClipLut = z.infer<typeof lutSchema>;

export const colorSchema = z
  .strictObject({
    temperature: rangedDefault(COLOR_RANGES.temperature, 0),
    tint: rangedDefault(COLOR_RANGES.tint, 0),
    exposure: rangedDefault(COLOR_RANGES.exposure, 0),
    highlights: rangedDefault(COLOR_RANGES.highlights, 0),
    shadows: rangedDefault(COLOR_RANGES.shadows, 0),
    lift: wheel(COLOR_RANGES.lift, 0),
    gamma: wheel(COLOR_RANGES.gamma, 1),
    gain: wheel(COLOR_RANGES.gain, 1),
    curves: z
      .strictObject({
        master: curve.optional(),
        r: curve.optional(),
        g: curve.optional(),
        b: curve.optional(),
      })
      .strict()
      .optional(),
    hsl: z.array(hslEntry).max(HSL_BANDS.length).optional(),
    lut: lutSchema.optional(),
  })
  .strict();
export type ClipColor = z.infer<typeof colorSchema>;
export const DEFAULT_COLOR: ClipColor = colorSchema.parse({});

export const colorVisualShape = { color: colorSchema.optional() };

export function resolveColor(clip: { color?: ClipColor | undefined }): ClipColor {
  return clip.color ?? DEFAULT_COLOR;
}

const BUILTIN_LUT_IDS = BUILTIN_LUTS.map((entry) => entry.id);

const colorPatch = z
  .strictObject({
    temperature: ranged(COLOR_RANGES.temperature).optional(),
    tint: ranged(COLOR_RANGES.tint).optional(),
    exposure: ranged(COLOR_RANGES.exposure).optional(),
    highlights: ranged(COLOR_RANGES.highlights).optional(),
    shadows: ranged(COLOR_RANGES.shadows).optional(),
    lift: wheelPatch(COLOR_RANGES.lift).optional(),
    gamma: wheelPatch(COLOR_RANGES.gamma).optional(),
    gain: wheelPatch(COLOR_RANGES.gain).optional(),
    /** A channel set to null removes its curve; omitted channels are unchanged. */
    curves: z
      .strictObject({
        master: curve.nullable().optional(),
        r: curve.nullable().optional(),
        g: curve.nullable().optional(),
        b: curve.nullable().optional(),
      })
      .strict()
      .optional(),
    /** Replaces the whole HSL list; entries that adjust nothing are dropped. */
    hsl: z.array(hslEntry).max(HSL_BANDS.length).optional(),
    /** null removes the LUT. */
    lut: lutSchema.nullable().optional(),
  })
  .strict();

type Wheel = ClipColor["lift"];
function mergeWheel(current: Wheel, patch: Partial<Wheel> | undefined): Wheel {
  return { ...current, ...definedEntries(patch ?? {}) };
}

function sortedCurve(points: { x: number; y: number }[]): { x: number; y: number }[] {
  return [...points].sort((a, b) => a.x - b.x);
}

const setColor = defineFeatureOperation(
  z
    .strictObject({ type: z.literal("set_clip_color"), clipId: identifier, color: colorPatch })
    .strict(),
  (document, operation) => {
    const patch = operation.color;
    if (Object.keys(definedEntries(patch)).length === 0) fail("VIDEO_EDITOR_VISUAL_EMPTY");
    return editClip(document, operation.clipId, "Adjust colour", (clip) => {
      const current = resolveColor(clip);
      const next: ClipColor = {
        temperature: patch.temperature ?? current.temperature,
        tint: patch.tint ?? current.tint,
        exposure: patch.exposure ?? current.exposure,
        highlights: patch.highlights ?? current.highlights,
        shadows: patch.shadows ?? current.shadows,
        lift: mergeWheel(current.lift, patch.lift),
        gamma: mergeWheel(current.gamma, patch.gamma),
        gain: mergeWheel(current.gain, patch.gain),
      };
      const curves: NonNullable<ClipColor["curves"]> = { ...(current.curves ?? {}) };
      for (const channel of CURVE_CHANNELS) {
        const incoming = patch.curves?.[channel];
        if (incoming === undefined) continue;
        if (incoming === null || isIdentityCurve(incoming)) delete curves[channel];
        else curves[channel] = sortedCurve(incoming);
      }
      if (Object.keys(curves).length > 0) next.curves = curves;
      const hsl = (patch.hsl ?? current.hsl)?.filter(
        (entry) => entry.hue !== 0 || entry.saturation !== 0 || entry.luminance !== 0,
      );
      if (hsl && hsl.length > 0) next.hsl = hsl;
      const lut = patch.lut === undefined ? current.lut : (patch.lut ?? undefined);
      if (lut) next.lut = lut;
      return withField(clip, "color", next, DEFAULT_COLOR);
    });
  },
);

const resetColor = defineFeatureOperation(
  z.strictObject({ type: z.literal("reset_clip_color"), clipId: identifier }).strict(),
  (document, operation) =>
    editClip(document, operation.clipId, "Reset colour", (clip) =>
      withField(clip, "color", undefined, DEFAULT_COLOR),
    ),
);

export const colorFeature = {
  id: "color",
  title: "Colour grading",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [setColor, resetColor] as const,
  validators: [
    (document) => {
      for (const clip of document.clips) {
        const lut = clip.color?.lut;
        if (!lut) continue;
        if (lut.data === undefined && lut.size === undefined) {
          if (!BUILTIN_LUT_IDS.includes(lut.id)) fail("VIDEO_EDITOR_LUT_INVALID");
          continue;
        }
        if (
          lut.data === undefined ||
          lut.size === undefined ||
          lut.data.length !== lutBase64Length(lut.size) ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(lut.data)
        )
          fail("VIDEO_EDITOR_LUT_INVALID");
      }
    },
  ],
  capabilities: {
    enums: { hslBands: HSL_BANDS, curveChannels: CURVE_CHANNELS, builtinLuts: BUILTIN_LUT_IDS },
    ranges: {
      "color.temperature": COLOR_RANGES.temperature,
      "color.tint": COLOR_RANGES.tint,
      "color.exposure": COLOR_RANGES.exposure,
      "color.highlights": COLOR_RANGES.highlights,
      "color.shadows": COLOR_RANGES.shadows,
      "color.lift": COLOR_RANGES.lift,
      "color.gamma": COLOR_RANGES.gamma,
      "color.gain": COLOR_RANGES.gain,
      "color.hsl": COLOR_RANGES.hslAdjust,
      "color.lut.intensity": COLOR_RANGES.lutIntensity,
      "color.lut.size": [LUT_MIN_SIZE, LUT_MAX_SIZE],
      "color.curve.points": [2, MAX_CURVE_POINTS],
    },
  },
  agentNotes: [
    "set_clip_color {clipId, color:{temperature,tint,exposure,highlights,shadows,lift:{r,g,b},gamma:{r,g,b},gain:{r,g,b},curves:{master|r|g|b: [{x,y}...]|null},hsl:[{band,hue,saturation,luminance}],lut:{id,intensity}|null}} changes only the fields you pass (neutral: offsets 0, gamma and gain 1; curve points are 0..1 and a channel set to null removes its curve; hsl replaces the whole list; builtin LUT ids are in enums.builtinLuts; ranges in get_video_capabilities). reset_clip_color {clipId} clears the grade.",
  ],
} satisfies EditorFeature;
