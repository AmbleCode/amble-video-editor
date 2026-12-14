import { z } from "zod";
import type { TitleClip } from "../editor";
import { VIDEO_EDITOR_MAX_DURATION } from "../limits";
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
import { TEXT_ANIMATION_PRESETS } from "./text-animation";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream E owns this file: title text styling. The base title fields (text, fontSize,
// color, background, position) stay in editor.ts so existing projects and operations
// are untouched. Everything here is optional and extends `title` (and caption styles).
// Values equal to the default are not stored; read them through `resolveTextStyle`.

export const TEXT_ALIGNS = ["left", "center", "right"] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];
export const TEXT_ANIMATIONS = TEXT_ANIMATION_PRESETS;
export type TextAnimationPreset = (typeof TEXT_ANIMATIONS)[number];
export const TEXT_POSITIONS = ["top", "middle", "bottom"] as const;
export type TextPosition = (typeof TEXT_POSITIONS)[number];
export const TEXT_RANGES = {
  fontSize: [8, 400],
  weight: [100, 900],
  lineHeight: [0.5, 3],
  letterSpacing: [-0.2, 2],
  outlineWidth: [0, 20],
  shadowBlur: [0, 50],
  shadowOffset: [-50, 50],
  shadowOpacity: [0, 1],
  animationDuration: [0.05, 5],
  boxOpacity: [0, 1],
  boxPadding: [0, 2],
  boxRadius: [0, 1],
  maxWidth: [0.1, 1],
} as const satisfies Record<string, NumberRange>;

/**
 * Font families the editor offers. Each id maps to a stack of fonts that ship with the
 * operating system (or fall back to a generic family), so a preview and an export on the
 * same computer match and no font file is ever loaded. The stored `font` is the id.
 */
export const TEXT_FONTS = [
  {
    id: "sans",
    label: "Sans",
    stack: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  },
  { id: "serif", label: "Serif", stack: 'Georgia, "Times New Roman", "Noto Serif", serif' },
  {
    id: "mono",
    label: "Mono",
    stack: 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
  },
  {
    id: "rounded",
    label: "Rounded",
    stack: 'ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", Nunito, system-ui, sans-serif',
  },
  {
    id: "display",
    label: "Display",
    stack: 'Impact, Haettenschweiler, "Franklin Gothic Heavy", "Arial Black", sans-serif',
  },
  {
    id: "condensed",
    label: "Condensed",
    stack: '"Arial Narrow", "Roboto Condensed", "Helvetica Neue Condensed", "Segoe UI", sans-serif',
  },
  {
    id: "humanist",
    label: "Humanist",
    stack: '"Gill Sans", "Trebuchet MS", Calibri, "Segoe UI", sans-serif',
  },
  {
    id: "geometric",
    label: "Geometric",
    stack: '"Avenir Next", Futura, "Century Gothic", "Trebuchet MS", sans-serif',
  },
  { id: "slab", label: "Slab", stack: 'Rockwell, "Roboto Slab", "Courier New", serif' },
  {
    id: "script",
    label: "Script",
    stack: '"Segoe Script", "Bradley Hand", "Snell Roundhand", "Comic Sans MS", cursive',
  },
] as const;
export const TEXT_FONT_IDS = TEXT_FONTS.map((font) => font.id) as unknown as readonly string[];
export const DEFAULT_FONT_ID = "sans";

/** CSS font-family stack for a stored font id. Unknown ids fall back to sans (never injected). */
export function fontStack(id: string | undefined): string {
  return (TEXT_FONTS.find((font) => font.id === id) ?? TEXT_FONTS[0]).stack;
}

export const textOutlineSchema = z
  .strictObject({
    color: hexColor.default("#000000"),
    width: rangedDefault(TEXT_RANGES.outlineWidth, 2),
  })
  .strict();
export const textShadowSchema = z
  .strictObject({
    color: hexColor.default("#000000"),
    blur: rangedDefault(TEXT_RANGES.shadowBlur, 4),
    x: rangedDefault(TEXT_RANGES.shadowOffset, 0),
    y: rangedDefault(TEXT_RANGES.shadowOffset, 2),
    opacity: rangedDefault(TEXT_RANGES.shadowOpacity, 0.6),
  })
  .strict();
export const textAnimationSchema = z
  .strictObject({
    preset: z.enum(TEXT_ANIMATIONS).default("none"),
    duration: rangedDefault(TEXT_RANGES.animationDuration, 0.5),
    /** Optional separate out-animation at the end of the clip. */
    out: z.enum(TEXT_ANIMATIONS).optional(),
  })
  .strict();

/** Fields merged into the title style (also reused for subtitle cue styling). */
export const textStyleShape = {
  font: z.string().min(1).max(80).optional(),
  weight: ranged(TEXT_RANGES.weight).optional(),
  italic: z.boolean().optional(),
  align: z.enum(TEXT_ALIGNS).optional(),
  lineHeight: ranged(TEXT_RANGES.lineHeight).optional(),
  letterSpacing: ranged(TEXT_RANGES.letterSpacing).optional(),
  outline: textOutlineSchema.optional(),
  shadow: textShadowSchema.optional(),
  animation: textAnimationSchema.optional(),
  /** Opacity of the background box; the box is drawn at 0.72 when absent. 0 hides it. */
  boxOpacity: ranged(TEXT_RANGES.boxOpacity).optional(),
  /** Box padding in em (multiples of the font size). */
  boxPadding: ranged(TEXT_RANGES.boxPadding).optional(),
  /** Box corner radius in em. */
  boxRadius: ranged(TEXT_RANGES.boxRadius).optional(),
  /** Widest a line may be, as a fraction of the canvas width. */
  maxWidth: ranged(TEXT_RANGES.maxWidth).optional(),
  /** Shrink the text until the block fits the safe area vertically. */
  autoFit: z.boolean().optional(),
  uppercase: z.boolean().optional(),
};
export const textStyleFieldsSchema = z.strictObject(textStyleShape).strict();
export type TextStyleFields = z.infer<typeof textStyleFieldsSchema>;
export type TextStyleKey = keyof TextStyleFields;
export const TEXT_STYLE_KEYS = Object.keys(textStyleShape) as TextStyleKey[];

export interface ResolvedTextStyle {
  font: string;
  weight: number;
  italic: boolean;
  align: TextAlign;
  lineHeight: number;
  letterSpacing: number;
  outline: { color: string; width: number } | null;
  shadow: { color: string; blur: number; x: number; y: number; opacity: number } | null;
  animation: {
    preset: TextAnimationPreset;
    duration: number;
    out: TextAnimationPreset | undefined;
  };
  boxOpacity: number;
  boxPadding: number;
  boxRadius: number;
  maxWidth: number;
  autoFit: boolean;
  uppercase: boolean;
}

/** What a title looked like before styling existed; also the value each field resets to. */
export const DEFAULT_TEXT_STYLE: ResolvedTextStyle = Object.freeze({
  font: DEFAULT_FONT_ID,
  weight: 600,
  italic: false,
  align: "center" as TextAlign,
  lineHeight: 1.2,
  letterSpacing: 0,
  outline: null,
  shadow: null,
  animation: Object.freeze({
    preset: "none" as TextAnimationPreset,
    duration: 0.5,
    out: undefined,
  }),
  boxOpacity: 0.72,
  boxPadding: 0.25,
  boxRadius: 0,
  maxWidth: 0.86,
  autoFit: false,
  uppercase: false,
});

function resolveOutline(fields: Partial<TextStyleFields> | undefined) {
  const outline = fields?.outline;
  return outline && outline.width > 0 ? { color: outline.color, width: outline.width } : null;
}

function resolveShadow(fields: Partial<TextStyleFields> | undefined) {
  const shadow = fields?.shadow;
  return shadow && shadow.opacity > 0 ? { ...shadow } : null;
}

function resolveAnimation(
  fields: Partial<TextStyleFields> | undefined,
  base: ResolvedTextStyle,
): ResolvedTextStyle["animation"] {
  const animation = fields?.animation;
  return {
    preset: animation?.preset ?? base.animation.preset,
    duration: animation?.duration ?? base.animation.duration,
    out: animation?.out,
  };
}

function resolveBox(
  fields: Partial<TextStyleFields> | undefined,
  base: ResolvedTextStyle,
): Pick<
  ResolvedTextStyle,
  "boxOpacity" | "boxPadding" | "boxRadius" | "maxWidth" | "autoFit" | "uppercase"
> {
  return {
    boxOpacity: fields?.boxOpacity ?? base.boxOpacity,
    boxPadding: fields?.boxPadding ?? base.boxPadding,
    boxRadius: fields?.boxRadius ?? base.boxRadius,
    maxWidth: fields?.maxWidth ?? base.maxWidth,
    autoFit: fields?.autoFit ?? base.autoFit,
    uppercase: fields?.uppercase ?? base.uppercase,
  };
}

/** Complete style for rendering: stored fields over the defaults. */
export function resolveTextStyle(
  fields: Partial<TextStyleFields> | undefined,
  base: ResolvedTextStyle = DEFAULT_TEXT_STYLE,
): ResolvedTextStyle {
  const f = fields ?? {};
  const d = base;
  return {
    font: f.font ?? d.font,
    weight: f.weight ?? d.weight,
    italic: f.italic ?? d.italic,
    align: f.align ?? d.align,
    lineHeight: f.lineHeight ?? d.lineHeight,
    letterSpacing: f.letterSpacing ?? d.letterSpacing,
    outline: resolveOutline(fields),
    shadow: resolveShadow(fields),
    animation: resolveAnimation(fields, d),
    ...resolveBox(fields, d),
  };
}

const NULLABLE_STYLE = Object.fromEntries(
  TEXT_STYLE_KEYS.map((key) => [key, textStyleShape[key].nullable().optional()]),
) as { [K in TextStyleKey]: z.ZodOptional<z.ZodNullable<(typeof textStyleShape)[K]>> };

/**
 * A style patch. Core title fields (size, colour, background, position) and every
 * extension field may be set; an extension field set to `null` resets to its default.
 */
export const titleStylePatchSchema = z
  .strictObject({
    fontSize: ranged(TEXT_RANGES.fontSize).optional(),
    color: hexColor.optional(),
    background: hexColor.optional(),
    position: z.enum(TEXT_POSITIONS).optional(),
    ...NULLABLE_STYLE,
  })
  .strict();
export type TitleStylePatch = z.infer<typeof titleStylePatchSchema>;

/** Merges a patch into a title and drops stored fields that equal their default. */
export function applyTitleStylePatch(
  title: TitleClip["title"],
  patch: TitleStylePatch,
): TitleClip["title"] {
  const next: Record<string, unknown> = { ...title };
  for (const key of ["fontSize", "color", "background", "position"] as const) {
    if (patch[key] !== undefined) next[key] = patch[key];
  }
  for (const key of TEXT_STYLE_KEYS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  if (typeof next.font === "string" && !TEXT_FONT_IDS.includes(next.font)) {
    fail("VIDEO_EDITOR_FONT_UNKNOWN");
  }
  return pruneDefaults(next) as TitleClip["title"];
}

/** Removes extension fields that equal the default so stored data stays minimal. */
export function pruneDefaults<T extends Record<string, unknown>>(
  style: T,
  base: ResolvedTextStyle = DEFAULT_TEXT_STYLE,
): T {
  const next: Record<string, unknown> = { ...style };
  const d = base;
  const defaults: Record<string, unknown> = {
    font: d.font,
    weight: d.weight,
    italic: d.italic,
    align: d.align,
    lineHeight: d.lineHeight,
    letterSpacing: d.letterSpacing,
    boxOpacity: d.boxOpacity,
    boxPadding: d.boxPadding,
    boxRadius: d.boxRadius,
    maxWidth: d.maxWidth,
    autoFit: d.autoFit,
    uppercase: d.uppercase,
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (next[key] === value) delete next[key];
  }
  const animation = next.animation as { preset?: string; out?: string } | undefined;
  if (
    animation &&
    (animation.preset ?? "none") === "none" &&
    (!animation.out || animation.out === "none")
  ) {
    delete next.animation;
  }
  return next as T;
}

export interface TitlePreset {
  id: string;
  label: string;
  /** Text shown in the template grid and used when no text is typed. */
  sample: string;
  /** Core title fields plus extension fields. */
  style: TitleStylePatch;
}

/** Ready-made looks for the Text tool and for agents (`preset` on add_styled_title). */
export const TITLE_PRESETS: readonly TitlePreset[] = [
  {
    id: "heading",
    label: "Heading",
    sample: "Heading",
    style: {
      fontSize: 110,
      color: "#ffffff",
      position: "middle",
      weight: 800,
      boxOpacity: 0,
      shadow: { color: "#000000", blur: 12, x: 0, y: 4, opacity: 0.55 },
      animation: { preset: "fade", duration: 0.6 },
    },
  },
  {
    id: "subtitle",
    label: "Subtitle",
    sample: "Subtitle",
    style: {
      fontSize: 52,
      color: "#e6e6e6",
      position: "bottom",
      weight: 500,
      boxOpacity: 0,
      shadow: { color: "#000000", blur: 8, x: 0, y: 2, opacity: 0.7 },
    },
  },
  {
    id: "lower-third",
    label: "Lower third",
    sample: "Name Surname",
    style: {
      fontSize: 46,
      color: "#ffffff",
      background: "#1d4ed8",
      position: "bottom",
      align: "left",
      weight: 700,
      boxOpacity: 0.92,
      boxPadding: 0.45,
      boxRadius: 0.12,
      maxWidth: 0.5,
      animation: { preset: "slide-right", duration: 0.5, out: "fade" },
    },
  },
  {
    id: "caption",
    label: "Caption",
    sample: "A caption",
    style: {
      fontSize: 42,
      color: "#ffffff",
      background: "#000000",
      position: "bottom",
      weight: 600,
      boxOpacity: 0.62,
      boxPadding: 0.3,
      boxRadius: 0.2,
    },
  },
  {
    id: "hero",
    label: "Hero",
    sample: "BIG IDEA",
    style: {
      fontSize: 150,
      color: "#ffffff",
      position: "middle",
      font: "display",
      weight: 900,
      uppercase: true,
      letterSpacing: 0.04,
      boxOpacity: 0,
      outline: { color: "#000000", width: 4 },
      animation: { preset: "zoom-in", duration: 0.55 },
    },
  },
  {
    id: "quote",
    label: "Quote",
    sample: "A quiet line worth reading",
    style: {
      fontSize: 66,
      color: "#f8f4e8",
      position: "middle",
      font: "serif",
      italic: true,
      weight: 400,
      boxOpacity: 0,
      lineHeight: 1.35,
      maxWidth: 0.7,
      animation: { preset: "fade", duration: 0.9 },
    },
  },
  {
    id: "outline",
    label: "Outline",
    sample: "Outline",
    style: {
      fontSize: 120,
      color: "#ffffff",
      position: "middle",
      weight: 900,
      boxOpacity: 0,
      outline: { color: "#111111", width: 7 },
      animation: { preset: "pop", duration: 0.5 },
    },
  },
  {
    id: "badge",
    label: "Badge",
    sample: "NEW",
    style: {
      fontSize: 40,
      color: "#ffffff",
      background: "#e11d48",
      position: "top",
      weight: 800,
      uppercase: true,
      letterSpacing: 0.08,
      boxOpacity: 1,
      boxPadding: 0.55,
      boxRadius: 0.5,
      animation: { preset: "bounce", duration: 0.7 },
    },
  },
  {
    id: "terminal",
    label: "Terminal",
    sample: "> typing a line",
    style: {
      fontSize: 50,
      color: "#7CFC9A",
      background: "#06120a",
      position: "bottom",
      font: "mono",
      weight: 500,
      boxOpacity: 0.88,
      boxPadding: 0.5,
      boxRadius: 0.08,
      align: "left",
      animation: { preset: "typewriter", duration: 1.6 },
    },
  },
];
export const TITLE_PRESET_IDS = TITLE_PRESETS.map((preset) => preset.id);

export function titlePreset(id: string): TitlePreset {
  const preset = TITLE_PRESETS.find((candidate) => candidate.id === id);
  if (!preset) fail("VIDEO_EDITOR_PRESET_UNKNOWN");
  return preset;
}

const BASE_TITLE = {
  fontSize: 64,
  color: "#ffffff",
  background: "#000000",
  position: "bottom",
} as const;

const identifierOptional = identifier.optional();
const styledTitleBase = {
  trackId: identifierOptional,
  text: z.string().min(1).max(500),
  start: durationNumber,
  duration: positiveDuration,
  preset: z.string().min(1).max(40).optional(),
  style: titleStylePatchSchema.optional(),
};

const addStyledTitle = defineFeatureOperation(
  z.strictObject({ type: z.literal("add_styled_title"), ...styledTitleBase }).strict(),
  (document, operation, context) => {
    if (operation.start + operation.duration > VIDEO_EDITOR_MAX_DURATION) fail("VIDEO_EDITOR_TIME");
    const id = context.id();
    const placed = placeOverlay(
      document,
      { trackId: operation.trackId, start: operation.start, duration: operation.duration },
      id,
    );
    let title: TitleClip["title"] = { text: operation.text, ...BASE_TITLE };
    if (operation.preset) title = applyTitleStylePatch(title, titlePreset(operation.preset).style);
    if (operation.style) title = applyTitleStylePatch(title, operation.style);
    const clip: TitleClip = {
      id,
      kind: "title",
      trackId: placed.track.id,
      title,
      start: placed.start,
      duration: placed.duration,
      inPoint: 0,
      opacity: 1,
      volume: 0,
      muted: true,
    };
    return {
      document: { ...document, clips: [...document.clips, clip] },
      label: `Add title "${operation.text.slice(0, 40)}"`,
    };
  },
);

const setTitleStyle = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_title_style"),
      clipId: identifier,
      preset: z.string().min(1).max(40).optional(),
      style: titleStylePatchSchema.optional(),
    })
    .strict(),
  (document, operation) => {
    const clip = findClip(document, operation.clipId);
    if (clip.kind !== "title") fail("VIDEO_EDITOR_CLIP_KIND");
    let title = clip.title;
    if (operation.preset) {
      // A preset replaces the whole look but keeps the words.
      title = applyTitleStylePatch(
        { text: title.text, ...BASE_TITLE },
        titlePreset(operation.preset).style,
      );
    }
    if (operation.style) title = applyTitleStylePatch(title, operation.style);
    if (sameJson(title, clip.title)) return null;
    return { document: replaceClip(document, { ...clip, title }), label: "Style title" };
  },
);

export const textFeature = {
  id: "text",
  title: "Text styling and animation",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [addStyledTitle, setTitleStyle] as const,
  validators: [],
  capabilities: {
    enums: {
      textAligns: TEXT_ALIGNS,
      textAnimations: TEXT_ANIMATIONS,
      textFonts: TEXT_FONT_IDS,
      titlePresets: TITLE_PRESET_IDS,
    },
    ranges: {
      "text.fontSize": TEXT_RANGES.fontSize,
      "text.weight": TEXT_RANGES.weight,
      "text.lineHeight": TEXT_RANGES.lineHeight,
      "text.letterSpacing": TEXT_RANGES.letterSpacing,
      "text.outline.width": TEXT_RANGES.outlineWidth,
      "text.shadow.blur": TEXT_RANGES.shadowBlur,
      "text.shadow.offset": TEXT_RANGES.shadowOffset,
      "text.shadow.opacity": TEXT_RANGES.shadowOpacity,
      "text.animation.duration": TEXT_RANGES.animationDuration,
      "text.boxOpacity": TEXT_RANGES.boxOpacity,
      "text.boxPadding": TEXT_RANGES.boxPadding,
      "text.boxRadius": TEXT_RANGES.boxRadius,
      "text.maxWidth": TEXT_RANGES.maxWidth,
    },
  },
  agentNotes: [
    "add_styled_title creates a title like add_title but styled in one step: { type, text, start, duration, trackId?, preset?, style? }. preset is one of enums.titlePresets (heading, subtitle, lower-third, caption, hero, quote, outline, badge, terminal); style is a patch with fontSize, color, background, position and the optional fields font (one of enums.textFonts, safe system stacks, never a custom font), weight, italic, align, lineHeight, letterSpacing, outline {color,width}, shadow {color,blur,x,y,opacity}, boxOpacity, boxPadding, boxRadius, maxWidth, autoFit, uppercase and animation {preset (enums.textAnimations), duration, out}. Ranges are in get_video_capabilities (text.*).",
    "set_title_style restyles an existing title clip (clipId) with the same preset and style patch; setting an optional style field to null resets it to its default. set_title still edits only text, fontSize, color, background and position and keeps the other style fields. Titles can hold several lines (use \\n) and wrap at maxWidth of the canvas; typewriter and word-by-word reveal the text over animation.duration seconds, and animation.out plays in reverse over the last animation.duration seconds. To move, scale or rotate a title use set_clip_transform.",
  ],
} satisfies EditorFeature;
