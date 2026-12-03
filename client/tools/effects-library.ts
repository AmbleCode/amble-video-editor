// Pure data and search behind the Effects tool panel. Stream C1 owns this file.
// No react-native import so it is unit tested in node.

import { buildGrade, gradePixel } from "../../shared/color-math";
import { lookState } from "../../shared/features/filters";
import { LOOKS, LOOK_CATEGORIES, type Look, type LookCategory } from "../../shared/looks";
import type { EditorOperation, VideoClip } from "../../shared/editor";

export interface EffectItem {
  id: string;
  name: string;
  keywords: string;
  /** Media clips only (chroma key needs pixels of its own). */
  mediaOnly?: boolean;
  /** The operation that adds this effect to a clip with default strength. */
  operation(clipId: string): EditorOperation;
}

export const EFFECT_ITEMS: readonly EffectItem[] = [
  {
    id: "blur",
    name: "Blur",
    keywords: "soft gaussian defocus",
    operation: (clipId) => ({ type: "set_clip_filters", clipId, filters: { blur: 8 } }),
  },
  {
    id: "vignette",
    name: "Vignette",
    keywords: "dark corners edges",
    operation: (clipId) => ({ type: "set_clip_filters", clipId, filters: { vignette: 0.5 } }),
  },
  {
    id: "grain",
    name: "Film grain",
    keywords: "noise texture analog",
    operation: (clipId) => ({ type: "set_clip_filters", clipId, filters: { grain: 0.3 } }),
  },
  {
    id: "sharpen",
    name: "Sharpen",
    keywords: "crisp detail unsharp",
    operation: (clipId) => ({ type: "set_clip_filters", clipId, filters: { sharpen: 0.5 } }),
  },
  {
    id: "sepia",
    name: "Sepia",
    keywords: "brown old warm tone",
    operation: (clipId) => ({ type: "set_clip_filters", clipId, filters: { sepia: 0.8 } }),
  },
  {
    id: "black-white",
    name: "Black and white",
    keywords: "grayscale monochrome desaturate",
    operation: (clipId) => ({ type: "set_clip_filters", clipId, filters: { grayscale: 1 } }),
  },
  {
    id: "invert",
    name: "Invert",
    keywords: "negative reverse colours",
    operation: (clipId) => ({ type: "set_clip_filters", clipId, filters: { invert: 1 } }),
  },
  {
    id: "chroma-key",
    name: "Chroma key",
    keywords: "green screen blue screen remove background key",
    mediaOnly: true,
    operation: (clipId) => ({ type: "set_clip_chroma_key", clipId, chromaKey: {} }),
  },
  {
    id: "ellipse-mask",
    name: "Ellipse mask",
    keywords: "oval crop shape cut out",
    operation: (clipId) => ({
      type: "set_clip_mask",
      clipId,
      mask: { shape: "ellipse", width: 0.8, height: 0.8, feather: 0.1 },
    }),
  },
  {
    id: "rounded-mask",
    name: "Rounded mask",
    keywords: "rounded rectangle corners card",
    operation: (clipId) => ({
      type: "set_clip_mask",
      clipId,
      mask: { shape: "rounded", width: 0.9, height: 0.9, cornerRadius: 0.2 },
    }),
  },
  {
    id: "multiply",
    name: "Multiply blend",
    keywords: "darken blend overlay",
    operation: (clipId) => ({ type: "set_clip_blend", clipId, blendMode: "multiply" }),
  },
  {
    id: "screen",
    name: "Screen blend",
    keywords: "lighten blend glow light leak",
    operation: (clipId) => ({ type: "set_clip_blend", clipId, blendMode: "screen" }),
  },
];

export type LibraryFilter = "all" | "effects" | LookCategory;
export const LIBRARY_FILTERS: readonly { id: LibraryFilter; label: string }[] = [
  { id: "all", label: "All" },
  ...LOOK_CATEGORIES.map((id) => ({ id, label: id[0]!.toUpperCase() + id.slice(1) })),
  { id: "effects", label: "Effects" },
];

const normalize = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .trim();

function matches(query: string, haystack: string): boolean {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const target = normalize(haystack);
  return words.every((word) => target.includes(word));
}

/** Looks and effects that match the search text and the category filter, in library order. */
export function searchLibrary(
  query: string,
  filter: LibraryFilter,
  clip: VideoClip | null,
): { looks: Look[]; effects: EffectItem[] } {
  const looks =
    filter === "effects"
      ? []
      : LOOKS.filter(
          (look) =>
            (filter === "all" || look.category === filter) &&
            matches(query, `${look.name} ${look.id} ${look.category}`),
        );
  const effects =
    filter === "all" || filter === "effects"
      ? EFFECT_ITEMS.filter(
          (item) =>
            (!item.mediaOnly || clip?.kind === "media") &&
            matches(query, `${item.name} ${item.keywords}`),
        )
      : [];
  return { looks, effects };
}

// Swatches: three familiar colours pushed through the look, so a card hints at the grade.
const SAMPLES: readonly [number, number, number][] = [
  [198, 138, 107], // skin
  [91, 143, 208], // sky
  [95, 154, 82], // foliage
];

const clamp255 = (value: number): number => Math.min(255, Math.max(0, value));
const hex = (rgb: readonly [number, number, number]): string =>
  `#${rgb.map((channel) => Math.round(clamp255(channel)).toString(16).padStart(2, "0")).join("")}`;

/** Approximates the look's CSS-style filters on one colour (enough for a swatch). */
function filterSample(
  rgb: [number, number, number],
  f: ReturnType<typeof lookState>["filters"],
): [number, number, number] {
  let [r, g, b] = rgb;
  const mix = (amount: number, matrix: number[]) => {
    const nr = matrix[0]! * r + matrix[1]! * g + matrix[2]! * b;
    const ng = matrix[3]! * r + matrix[4]! * g + matrix[5]! * b;
    const nb = matrix[6]! * r + matrix[7]! * g + matrix[8]! * b;
    r = r + (nr - r) * amount;
    g = g + (ng - g) * amount;
    b = b + (nb - b) * amount;
  };
  if (f.sepia > 0) mix(f.sepia, [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131]);
  if (f.grayscale > 0)
    mix(f.grayscale, [0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722]);
  if (f.saturation !== 0) {
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const k = 1 + f.saturation;
    [r, g, b] = [l + (r - l) * k, l + (g - l) * k, l + (b - l) * k];
  }
  if (f.hue !== 0) {
    const angle = (f.hue * Math.PI) / 180;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    mix(1, [
      0.213 + c * 0.787 - s * 0.213,
      0.715 - c * 0.715 - s * 0.715,
      0.072 - c * 0.072 + s * 0.928,
      0.213 - c * 0.213 + s * 0.143,
      0.715 + c * 0.285 + s * 0.14,
      0.072 - c * 0.072 - s * 0.283,
      0.213 - c * 0.213 - s * 0.787,
      0.715 - c * 0.715 + s * 0.715,
      0.072 + c * 0.928 + s * 0.072,
    ]);
  }
  const gain = 1 + f.brightness;
  const contrast = 1 + f.contrast;
  [r, g, b] = [r, g, b].map((v) => (v * gain - 128) * contrast + 128) as [number, number, number];
  if (f.invert > 0)
    [r, g, b] = [
      r + (255 - 2 * r) * f.invert,
      g + (255 - 2 * g) * f.invert,
      b + (255 - 2 * b) * f.invert,
    ];
  return [clamp255(r), clamp255(g), clamp255(b)];
}

/** Three hex colours showing what the look does to skin, sky and foliage tones. */
export function lookSwatch(look: Look): [string, string, string] {
  const state = lookState(look, 1);
  const grade = buildGrade(state.color);
  return SAMPLES.map((sample) => {
    const graded = grade ? gradePixel(grade, sample[0], sample[1], sample[2]) : sample;
    return hex(filterSample([...graded] as [number, number, number], state.filters));
  }) as [string, string, string];
}
