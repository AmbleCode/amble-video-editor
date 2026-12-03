import { z } from "zod";
import { LOOKS, LOOK_CATEGORIES, LOOK_FILTER_KEYS, findLook, mixToward, type Look } from "../looks";
import { fail, identifier, ranged, rangedDefault, type NumberRange } from "./common";
import { COLOR_RANGES, DEFAULT_COLOR, type ClipColor } from "./color";
import { defineFeatureOperation, type EditorFeature } from "./types";
import { definedEntries, editClip, withField } from "./visual-ops";

// Stream C1 owns this file: per-clip filters and named looks. Neutral value is 0 for every
// field (so `{}` means "no filter"). blur is in pixels at the project resolution.

export const FILTER_RANGES = {
  brightness: [-1, 1],
  contrast: [-1, 1],
  saturation: [-1, 1],
  hue: [-180, 180],
  blur: [0, 200],
  grayscale: [0, 1],
  sepia: [0, 1],
  invert: [0, 1],
  vignette: [0, 1],
  grain: [0, 1],
  sharpen: [0, 1],
} as const satisfies Record<string, NumberRange>;
export const LOOK_INTENSITY_RANGE = [0, 1] as const satisfies NumberRange;

export const filtersSchema = z
  .strictObject({
    brightness: rangedDefault(FILTER_RANGES.brightness, 0),
    contrast: rangedDefault(FILTER_RANGES.contrast, 0),
    saturation: rangedDefault(FILTER_RANGES.saturation, 0),
    hue: rangedDefault(FILTER_RANGES.hue, 0),
    blur: rangedDefault(FILTER_RANGES.blur, 0),
    grayscale: rangedDefault(FILTER_RANGES.grayscale, 0),
    sepia: rangedDefault(FILTER_RANGES.sepia, 0),
    invert: rangedDefault(FILTER_RANGES.invert, 0),
    vignette: rangedDefault(FILTER_RANGES.vignette, 0),
    grain: rangedDefault(FILTER_RANGES.grain, 0),
    sharpen: rangedDefault(FILTER_RANGES.sharpen, 0),
    /** Id of the look (see shared/looks.ts) that last filled these values; null for none. */
    preset: z.string().min(1).max(40).nullable().default(null),
  })
  .strict();
export type ClipFilters = z.infer<typeof filtersSchema>;
export const DEFAULT_FILTERS: ClipFilters = filtersSchema.parse({});

export const filtersVisualShape = { filters: filtersSchema.optional() };

export function resolveFilters(clip: { filters?: ClipFilters | undefined }): ClipFilters {
  return clip.filters ?? DEFAULT_FILTERS;
}

const filtersPatch = z
  .strictObject({
    brightness: ranged(FILTER_RANGES.brightness).optional(),
    contrast: ranged(FILTER_RANGES.contrast).optional(),
    saturation: ranged(FILTER_RANGES.saturation).optional(),
    hue: ranged(FILTER_RANGES.hue).optional(),
    blur: ranged(FILTER_RANGES.blur).optional(),
    grayscale: ranged(FILTER_RANGES.grayscale).optional(),
    sepia: ranged(FILTER_RANGES.sepia).optional(),
    invert: ranged(FILTER_RANGES.invert).optional(),
    vignette: ranged(FILTER_RANGES.vignette).optional(),
    grain: ranged(FILTER_RANGES.grain).optional(),
    sharpen: ranged(FILTER_RANGES.sharpen).optional(),
  })
  .strict();

const clamp = (value: number, range: NumberRange): number =>
  Math.min(range[1], Math.max(range[0], value));
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

function wheelOf(
  value: number | readonly [number, number, number] | undefined,
  neutral: number,
  amount: number,
  range: NumberRange,
) {
  const triple =
    value === undefined
      ? [neutral, neutral, neutral]
      : typeof value === "number"
        ? [value, value, value]
        : value;
  return {
    r: round3(clamp(mixToward(neutral, triple[0]!, amount), range)),
    g: round3(clamp(mixToward(neutral, triple[1]!, amount), range)),
    b: round3(clamp(mixToward(neutral, triple[2]!, amount), range)),
  };
}

/** The filters and colour a look produces at `amount` (0 = no change, 1 = full look). */
export function lookState(look: Look, amount: number): { filters: ClipFilters; color: ClipColor } {
  const filters: ClipFilters = { ...DEFAULT_FILTERS, preset: look.id };
  for (const key of LOOK_FILTER_KEYS) {
    const target = look.filters?.[key];
    if (target !== undefined)
      filters[key] = round3(clamp(mixToward(0, target, amount), FILTER_RANGES[key]));
  }
  const recipe = look.color ?? {};
  const color: ClipColor = {
    ...DEFAULT_COLOR,
    temperature: round3(
      clamp(mixToward(0, recipe.temperature ?? 0, amount), COLOR_RANGES.temperature),
    ),
    tint: round3(clamp(mixToward(0, recipe.tint ?? 0, amount), COLOR_RANGES.tint)),
    exposure: round3(clamp(mixToward(0, recipe.exposure ?? 0, amount), COLOR_RANGES.exposure)),
    highlights: round3(
      clamp(mixToward(0, recipe.highlights ?? 0, amount), COLOR_RANGES.highlights),
    ),
    shadows: round3(clamp(mixToward(0, recipe.shadows ?? 0, amount), COLOR_RANGES.shadows)),
    lift: wheelOf(recipe.lift, 0, amount, COLOR_RANGES.lift),
    gamma: wheelOf(recipe.gamma, 1, amount, COLOR_RANGES.gamma),
    gain: wheelOf(recipe.gain, 1, amount, COLOR_RANGES.gain),
  };
  if (look.lut) color.lut = { id: look.lut, intensity: round3(amount) };
  return { filters, color };
}

const setFilters = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_clip_filters"),
      clipId: identifier,
      filters: filtersPatch,
    })
    .strict(),
  (document, operation) => {
    const patch = definedEntries(operation.filters);
    if (Object.keys(patch).length === 0) fail("VIDEO_EDITOR_VISUAL_EMPTY");
    return editClip(document, operation.clipId, "Adjust filters", (clip) => {
      // A hand edit leaves the look it started from, so the label is cleared.
      const next: ClipFilters = { ...resolveFilters(clip), ...patch, preset: null };
      return withField(clip, "filters", next, DEFAULT_FILTERS);
    });
  },
);

const applyLook = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("apply_clip_look"),
      clipId: identifier,
      look: z.string().min(1).max(40),
      intensity: ranged(LOOK_INTENSITY_RANGE).optional(),
    })
    .strict(),
  (document, operation) => {
    const look = findLook(operation.look);
    if (!look) fail("VIDEO_EDITOR_LOOK_UNKNOWN");
    return editClip(document, operation.clipId, `Look: ${look.name}`, (clip) => {
      const state = lookState(look, operation.intensity ?? 1);
      let next = withField(clip, "filters", state.filters, DEFAULT_FILTERS);
      next = withField(next, "color", state.color, DEFAULT_COLOR);
      return next;
    });
  },
);

const resetFilters = defineFeatureOperation(
  z.strictObject({ type: z.literal("reset_clip_filters"), clipId: identifier }).strict(),
  (document, operation) =>
    editClip(document, operation.clipId, "Reset filters", (clip) =>
      withField(clip, "filters", undefined, DEFAULT_FILTERS),
    ),
);

export const filtersFeature = {
  id: "filters",
  title: "Filters and looks",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [setFilters, applyLook, resetFilters] as const,
  validators: [],
  capabilities: {
    enums: {
      lookIds: LOOKS.map((look) => look.id),
      lookCategories: LOOK_CATEGORIES,
      filterPixelEffects: ["vignette", "grain", "sharpen"],
    },
    ranges: {
      ...(Object.fromEntries(
        Object.entries(FILTER_RANGES).map(([name, range]) => [`filters.${name}`, range]),
      ) as Record<string, NumberRange>),
      "look.intensity": LOOK_INTENSITY_RANGE,
    },
  },
  agentNotes: [
    "set_clip_filters {clipId, filters:{brightness,contrast,saturation,hue,blur,grayscale,sepia,invert,vignette,grain,sharpen}} changes only the fields you pass (brightness/contrast/saturation are -1..1 around 0; hue in degrees; blur in pixels at project resolution; ranges in get_video_capabilities); reset_clip_filters {clipId} clears them.",
    "apply_clip_look {clipId, look, intensity?} replaces the clip's filters and colour with a named look (ids in enums.lookIds; list_video_looks describes them); intensity 0..1 scales the look toward neutral. vignette, grain and sharpen are rendered per pixel and cost more at high resolutions.",
  ],
} satisfies EditorFeature;
