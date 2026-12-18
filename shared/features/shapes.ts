import { z } from "zod";
import type { ShapeClip } from "../editor";
import {
  durationNumber,
  fail,
  hexColor,
  identifier,
  positiveDuration,
  ranged,
  rangedDefault,
  type NumberRange,
} from "./common";
import { findClip, placeOverlay, replaceClip, sameJson } from "./overlay-ops";
import { MAX_SVG_INPUT_CHARS, sanitizeSvg, validateStoredSvg } from "./svg";
import { textShadowSchema } from "./text";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream E owns this file: the `shape` clip kind (shapes, stickers, SVG).
// Shape clips sit on "title" (overlay) tracks, like titles, and have no source media.
// The box is placed in canvas fractions (0-1 of width/height) from the top-left.
// Move, scale and rotate a shape with the clip transform; x/y/width/height are its box.

export const SHAPE_TYPES = [
  "rectangle",
  "ellipse",
  "triangle",
  "line",
  "arrow",
  "star",
  "polygon",
  "sticker",
  "svg",
  "speech-bubble",
] as const;
export type ShapeType = (typeof SHAPE_TYPES)[number];
export const SHAPE_RANGES = {
  position: [-1, 2],
  size: [0.005, 2],
  strokeWidth: [0, 100],
  cornerRadius: [0, 1],
  sides: [3, 12],
  fillOpacity: [0, 1],
  innerRadius: [0.1, 0.95],
} as const satisfies Record<string, NumberRange>;
export const MAX_SVG_BYTES = 20_000;

/** Emoji stickers drawn as text with the system emoji font. `stickerId` picks one by name. */
export const STICKERS = [
  { id: "smile", emoji: "😀", label: "Smile" },
  { id: "joy", emoji: "😂", label: "Joy" },
  { id: "heart-eyes", emoji: "😍", label: "Heart eyes" },
  { id: "cool", emoji: "😎", label: "Cool" },
  { id: "wow", emoji: "🤩", label: "Wow" },
  { id: "think", emoji: "🤔", label: "Thinking" },
  { id: "party", emoji: "🥳", label: "Party" },
  { id: "cry", emoji: "😭", label: "Cry" },
  { id: "thumbs-up", emoji: "👍", label: "Thumbs up" },
  { id: "clap", emoji: "👏", label: "Clap" },
  { id: "wave", emoji: "👋", label: "Wave" },
  { id: "point", emoji: "👉", label: "Point" },
  { id: "fire", emoji: "🔥", label: "Fire" },
  { id: "sparkles", emoji: "✨", label: "Sparkles" },
  { id: "star", emoji: "⭐", label: "Star" },
  { id: "heart", emoji: "❤️", label: "Heart" },
  { id: "hundred", emoji: "💯", label: "100" },
  { id: "check", emoji: "✅", label: "Check" },
  { id: "cross", emoji: "❌", label: "Cross" },
  { id: "warning", emoji: "⚠️", label: "Warning" },
  { id: "question", emoji: "❓", label: "Question" },
  { id: "exclaim", emoji: "❗", label: "Exclamation" },
  { id: "idea", emoji: "💡", label: "Idea" },
  { id: "rocket", emoji: "🚀", label: "Rocket" },
  { id: "trophy", emoji: "🏆", label: "Trophy" },
  { id: "medal", emoji: "🥇", label: "Gold medal" },
  { id: "gift", emoji: "🎁", label: "Gift" },
  { id: "confetti", emoji: "🎉", label: "Confetti" },
  { id: "music", emoji: "🎵", label: "Music" },
  { id: "camera", emoji: "📷", label: "Camera" },
  { id: "clapper", emoji: "🎬", label: "Clapper" },
  { id: "mic", emoji: "🎤", label: "Microphone" },
  { id: "play", emoji: "▶️", label: "Play" },
  { id: "bell", emoji: "🔔", label: "Bell" },
  { id: "pin", emoji: "📍", label: "Pin" },
  { id: "eyes", emoji: "👀", label: "Eyes" },
  { id: "sun", emoji: "☀️", label: "Sun" },
  { id: "moon", emoji: "🌙", label: "Moon" },
  { id: "rainbow", emoji: "🌈", label: "Rainbow" },
  { id: "crown", emoji: "👑", label: "Crown" },
] as const;
export const STICKER_IDS = STICKERS.map((sticker) => sticker.id) as readonly string[];

export function stickerEmoji(id: string | undefined): string | undefined {
  return STICKERS.find((sticker) => sticker.id === id)?.emoji;
}

const emojiText = z
  .string()
  .min(1)
  .max(16)
  .refine((value) =>
    Array.from(value).every((character) => {
      const code = character.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f && !'<>&"'.includes(character);
    }),
  );

/** Fields every shape has once stored. */
export const shapeStyleSchema = z
  .strictObject({
    type: z.enum(SHAPE_TYPES),
    x: rangedDefault(SHAPE_RANGES.position, 0.25),
    y: rangedDefault(SHAPE_RANGES.position, 0.25),
    width: rangedDefault(SHAPE_RANGES.size, 0.5),
    height: rangedDefault(SHAPE_RANGES.size, 0.5),
    fill: hexColor.default("#ffffff"),
    stroke: hexColor.default("#000000"),
    strokeWidth: rangedDefault(SHAPE_RANGES.strokeWidth, 0),
    cornerRadius: rangedDefault(SHAPE_RANGES.cornerRadius, 0),
    /** Polygon and star point count. */
    sides: ranged(SHAPE_RANGES.sides).optional(),
    /** Built-in sticker id when type is "sticker". */
    stickerId: identifier.optional(),
    /** Sanitised SVG markup when type is "svg" (see svg.ts for the sanitiser policy). */
    svg: z.string().min(1).max(MAX_SVG_BYTES).optional(),
    /** Fill opacity (the stroke stays opaque); 0 gives an outline-only shape. */
    fillOpacity: ranged(SHAPE_RANGES.fillOpacity).optional(),
    /** Star inner radius as a fraction of the outer radius. */
    innerRadius: ranged(SHAPE_RANGES.innerRadius).optional(),
    /** The emoji drawn for a sticker. */
    emoji: emojiText.optional(),
    flipX: z.boolean().optional(),
    flipY: z.boolean().optional(),
    shadow: textShadowSchema.optional(),
  })
  .strict();
export type ShapeStyle = z.infer<typeof shapeStyleSchema>;

const COMMON_FIELDS = {
  x: ranged(SHAPE_RANGES.position),
  y: ranged(SHAPE_RANGES.position),
  width: ranged(SHAPE_RANGES.size),
  height: ranged(SHAPE_RANGES.size),
  fill: hexColor,
  stroke: hexColor,
  strokeWidth: ranged(SHAPE_RANGES.strokeWidth),
  cornerRadius: ranged(SHAPE_RANGES.cornerRadius),
};
const OPTIONAL_FIELDS = {
  sides: ranged(SHAPE_RANGES.sides),
  stickerId: identifier,
  svg: z.string().min(1).max(MAX_SVG_INPUT_CHARS),
  fillOpacity: ranged(SHAPE_RANGES.fillOpacity),
  innerRadius: ranged(SHAPE_RANGES.innerRadius),
  emoji: emojiText,
  flipX: z.boolean(),
  flipY: z.boolean(),
  shadow: textShadowSchema,
};
const commonOptional = Object.fromEntries(
  Object.entries(COMMON_FIELDS).map(([key, schema]) => [key, schema.optional()]),
) as { [K in keyof typeof COMMON_FIELDS]: z.ZodOptional<(typeof COMMON_FIELDS)[K]> };

/** Creation input: only the type is required; defaults are filled by `buildShape`. */
export const shapeInputSchema = z
  .strictObject({
    type: z.enum(SHAPE_TYPES),
    ...commonOptional,
    ...(Object.fromEntries(
      Object.entries(OPTIONAL_FIELDS).map(([key, schema]) => [key, schema.optional()]),
    ) as { [K in keyof typeof OPTIONAL_FIELDS]: z.ZodOptional<(typeof OPTIONAL_FIELDS)[K]> }),
  })
  .strict();
export type ShapeInput = z.infer<typeof shapeInputSchema>;

/** Update input: optional fields may be `null` to clear them. */
export const shapePatchSchema = z
  .strictObject({
    type: z.enum(SHAPE_TYPES).optional(),
    ...commonOptional,
    ...(Object.fromEntries(
      Object.entries(OPTIONAL_FIELDS).map(([key, schema]) => [key, schema.nullable().optional()]),
    ) as {
      [K in keyof typeof OPTIONAL_FIELDS]: z.ZodOptional<
        z.ZodNullable<(typeof OPTIONAL_FIELDS)[K]>
      >;
    }),
  })
  .strict();
export type ShapePatch = z.infer<typeof shapePatchSchema>;

const SVG_ERROR_CODES = new Set([
  "VIDEO_EDITOR_SVG_INVALID",
  "VIDEO_EDITOR_SVG_UNSAFE",
  "VIDEO_EDITOR_SVG_TOO_LARGE",
]);

/** Sanitises or rejects with the sanitiser's code. */
function cleanSvg(svg: string): { svg: string; aspect: number } {
  const result = sanitizeSvg(svg);
  if (!result.ok) {
    if (!SVG_ERROR_CODES.has(result.code)) fail("VIDEO_EDITOR_SVG_INVALID");
    fail(result.code);
  }
  return { svg: result.svg, aspect: result.viewBox.width / result.viewBox.height };
}

const LINE_TYPES = new Set<ShapeType>(["line", "arrow"]);

function shapeSize(
  input: ShapeInput,
  type: ShapeType,
  canvasAspect: number,
): { isLine: boolean; wide: boolean; width: number; height: number } {
  const isLine = LINE_TYPES.has(type);
  const wide = type === "rectangle" || type === "speech-bubble";
  const width = input.width ?? (isLine ? 0.4 : wide ? 0.4 : 0.25);
  const squareHeight = Math.min(2, width * canvasAspect);
  const height =
    input.height ??
    (isLine
      ? 0.005
      : wide
        ? Math.min(2, squareHeight * (type === "speech-bubble" ? 0.7 : 0.6))
        : squareHeight);
  return { isLine, wide, width, height };
}

/** Fills in per-type defaults. `aspect` is canvas width / height (a square box needs h = w * aspect). */
export function buildShape(input: ShapeInput, canvasAspect: number): ShapeStyle {
  const type = input.type;
  const { isLine, width, height } = shapeSize(input, type, canvasAspect);
  const stored: Record<string, unknown> = {
    type,
    x: input.x ?? (1 - width) / 2,
    y: input.y ?? (1 - height) / 2,
    width,
    height,
    fill: input.fill ?? "#ffffff",
    stroke: input.stroke ?? (isLine ? "#ffffff" : "#000000"),
    strokeWidth: input.strokeWidth ?? (isLine ? 8 : 0),
    cornerRadius: input.cornerRadius ?? (type === "speech-bubble" ? 0.25 : 0),
  };
  for (const key of ["sides", "fillOpacity", "innerRadius", "flipX", "flipY", "shadow"] as const) {
    if (input[key] !== undefined) stored[key] = input[key];
  }
  if (type === "sticker") {
    const emoji = input.emoji ?? stickerEmoji(input.stickerId);
    if (!emoji)
      fail(input.stickerId ? "VIDEO_EDITOR_STICKER_UNKNOWN" : "VIDEO_EDITOR_SHAPE_INVALID");
    stored.emoji = emoji;
    if (input.stickerId && stickerEmoji(input.stickerId)) stored.stickerId = input.stickerId;
  }
  if (type === "svg") {
    if (!input.svg) fail("VIDEO_EDITOR_SHAPE_INVALID");
    stored.svg = cleanSvg(input.svg!).svg;
  }
  return shapeStyleSchema.parse(stored);
}

/** Applies an update to a stored shape (re-sanitising SVG, resolving stickers). */
export function patchShape(shape: ShapeStyle, patch: ShapePatch): ShapeStyle {
  const next: Record<string, unknown> = { ...shape };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  const type = next.type as ShapeType;
  if (type === "svg") {
    if (typeof next.svg !== "string") fail("VIDEO_EDITOR_SHAPE_INVALID");
    if (patch.svg) next.svg = cleanSvg(patch.svg).svg;
  } else {
    delete next.svg;
  }
  if (type === "sticker") {
    if (patch.stickerId && !patch.emoji) {
      const emoji = stickerEmoji(patch.stickerId);
      if (!emoji) fail("VIDEO_EDITOR_STICKER_UNKNOWN");
      next.emoji = emoji;
    }
    if (typeof next.emoji !== "string") fail("VIDEO_EDITOR_SHAPE_INVALID");
  }
  if (typeof next.stickerId === "string" && stickerEmoji(next.stickerId) === undefined) {
    fail("VIDEO_EDITOR_STICKER_UNKNOWN");
  }
  return shapeStyleSchema.parse(next);
}

const placement = {
  trackId: identifier.optional(),
  start: durationNumber,
  duration: positiveDuration,
};

function newShapeClip(
  id: string,
  trackId: string,
  start: number,
  duration: number,
  shape: ShapeStyle,
): ShapeClip {
  return {
    id,
    kind: "shape",
    trackId,
    shape,
    start,
    duration,
    inPoint: 0,
    opacity: 1,
    volume: 0,
    muted: true,
  };
}

const addShape = defineFeatureOperation(
  z.strictObject({ type: z.literal("add_shape"), ...placement, shape: shapeInputSchema }).strict(),
  (document, operation, context) => {
    const id = context.id();
    const placed = placeOverlay(document, operation, id);
    const shape = buildShape(operation.shape, document.width / document.height);
    return {
      document: {
        ...document,
        clips: [
          ...document.clips,
          newShapeClip(id, placed.track.id, placed.start, placed.duration, shape),
        ],
      },
      label: `Add ${shape.type}`,
    };
  },
);

const addSvg = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("add_svg"),
      ...placement,
      svg: z.string().min(1).max(MAX_SVG_INPUT_CHARS),
      /** Width of the box as a fraction of the canvas width; the height follows the SVG's aspect ratio. */
      width: ranged(SHAPE_RANGES.size).optional(),
      x: ranged(SHAPE_RANGES.position).optional(),
      y: ranged(SHAPE_RANGES.position).optional(),
    })
    .strict(),
  (document, operation, context) => {
    const id = context.id();
    const placed = placeOverlay(document, operation, id);
    const clean = cleanSvg(operation.svg);
    const canvasAspect = document.width / document.height;
    let width = operation.width ?? 0.3;
    let height = (width * canvasAspect) / clean.aspect;
    if (height > 1) {
      height = 1;
      width = (height * clean.aspect) / canvasAspect;
    }
    const shape = shapeStyleSchema.parse({
      type: "svg",
      svg: clean.svg,
      width: Math.max(SHAPE_RANGES.size[0], width),
      height: Math.max(SHAPE_RANGES.size[0], height),
      x: operation.x ?? (1 - width) / 2,
      y: operation.y ?? (1 - height) / 2,
    });
    return {
      document: {
        ...document,
        clips: [
          ...document.clips,
          newShapeClip(id, placed.track.id, placed.start, placed.duration, shape),
        ],
      },
      label: "Add SVG graphic",
    };
  },
);

const updateShape = defineFeatureOperation(
  z
    .strictObject({ type: z.literal("update_shape"), clipId: identifier, shape: shapePatchSchema })
    .strict(),
  (document, operation) => {
    const clip = findClip(document, operation.clipId);
    if (clip.kind !== "shape") fail("VIDEO_EDITOR_CLIP_KIND");
    const shape = patchShape(clip.shape, operation.shape);
    if (sameJson(shape, clip.shape)) return null;
    return { document: replaceClip(document, { ...clip, shape }), label: `Change ${shape.type}` };
  },
);

export const shapesFeature = {
  id: "shapes",
  title: "Shapes, stickers and SVG",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [addShape, addSvg, updateShape] as const,
  validators: [
    (document) => {
      for (const clip of document.clips) {
        if (clip.kind !== "shape") continue;
        const { shape } = clip;
        if (shape.type === "svg") {
          if (!shape.svg) fail("VIDEO_EDITOR_SHAPE_INVALID");
          const checked = validateStoredSvg(shape.svg!);
          if (!checked.ok) fail(checked.code);
        }
        if (shape.type === "sticker" && !shape.emoji && !stickerEmoji(shape.stickerId)) {
          fail("VIDEO_EDITOR_SHAPE_INVALID");
        }
      }
    },
  ],
  capabilities: {
    enums: { shapeTypes: SHAPE_TYPES, stickers: STICKER_IDS },
    ranges: {
      "shape.position": SHAPE_RANGES.position,
      "shape.size": SHAPE_RANGES.size,
      "shape.strokeWidth": SHAPE_RANGES.strokeWidth,
      "shape.cornerRadius": SHAPE_RANGES.cornerRadius,
      "shape.sides": SHAPE_RANGES.sides,
      "shape.fillOpacity": SHAPE_RANGES.fillOpacity,
      "shape.innerRadius": SHAPE_RANGES.innerRadius,
      "svg.maxStoredChars": [1, MAX_SVG_BYTES],
    },
  },
  agentNotes: [
    "add_shape puts a shape clip on a title/overlay track: { type, start, duration, trackId?, shape: { type, ... } } where shape.type is one of enums.shapeTypes (rectangle with cornerRadius for a rounded rectangle, ellipse, triangle, line, arrow, star, polygon, speech-bubble, sticker, svg). x, y, width and height are fractions of the canvas from the top-left (a line or arrow runs from (x,y) to (x+width,y+height); flipY mirrors it), fill and stroke are #rrggbb, strokeWidth is in project pixels, fillOpacity 0 gives an outline, star and polygon take sides (3-12), star takes innerRadius, shadow is {color,blur,x,y,opacity}. A sticker is a system emoji: give emoji or stickerId (enums.stickers). update_shape changes a shape clip (clipId, shape patch; an optional field set to null is removed).",
    "add_svg imports vector art: { type, svg, start, duration, width? (fraction of canvas width), x?, y? }. The SVG is parsed and rebuilt from an allow-list (svg, g, path, rect, circle, ellipse, line, polyline, polygon, defs, linearGradient, radialGradient, stop, clipPath; presentation attributes only; no text, images, style sheets, scripts, filters or external references) and is rejected with VIDEO_EDITOR_SVG_UNSAFE, VIDEO_EDITOR_SVG_INVALID or VIDEO_EDITOR_SVG_TOO_LARGE otherwise; the stored markup is at most 20000 characters. Convert text to paths before importing.",
  ],
} satisfies EditorFeature;
