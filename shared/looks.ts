// Named looks (one-click grades). The values are Amble's own; names are common photographic
// terms. A look is a recipe over the same fields as `filters` and `color`: applying one
// copies the numbers into the clip, so the result stays editable and agents can read it.

export const LOOK_FILTER_KEYS = [
  "brightness",
  "contrast",
  "saturation",
  "hue",
  "blur",
  "grayscale",
  "sepia",
  "invert",
  "vignette",
  "grain",
  "sharpen",
] as const;
export type LookFilterKey = (typeof LOOK_FILTER_KEYS)[number];

export const LOOK_CATEGORIES = ["cinematic", "vintage", "mono", "mood", "vivid"] as const;
export type LookCategory = (typeof LOOK_CATEGORIES)[number];

type Wheel = number | readonly [number, number, number];

export interface Look {
  id: string;
  name: string;
  category: LookCategory;
  filters?: Partial<Record<LookFilterKey, number>>;
  color?: {
    temperature?: number;
    tint?: number;
    exposure?: number;
    highlights?: number;
    shadows?: number;
    lift?: Wheel;
    gamma?: Wheel;
    gain?: Wheel;
  };
  /** Built-in LUT id (see BUILTIN_LUTS in color-math.ts). */
  lut?: string;
}

export const LOOKS: readonly Look[] = [
  // Cinematic
  {
    id: "teal-orange",
    name: "Teal and orange",
    category: "cinematic",
    lut: "teal-orange",
    filters: { contrast: 0.12, saturation: 0.1, vignette: 0.2 },
  },
  {
    id: "blockbuster",
    name: "Blockbuster",
    category: "cinematic",
    filters: { contrast: 0.2, saturation: 0.05, vignette: 0.3 },
    color: { temperature: 0.12, shadows: -0.15, highlights: -0.1 },
  },
  {
    id: "cold-thriller",
    name: "Cold thriller",
    category: "cinematic",
    filters: { contrast: 0.15, saturation: -0.25, vignette: 0.35 },
    color: { temperature: -0.35, tint: 0.05, exposure: -0.15 },
  },
  {
    id: "warm-drama",
    name: "Warm drama",
    category: "cinematic",
    filters: { contrast: 0.1, saturation: -0.05, vignette: 0.25 },
    color: { temperature: 0.3, shadows: 0.1, gamma: 0.95 },
  },
  {
    id: "golden-hour",
    name: "Golden hour",
    category: "cinematic",
    lut: "golden-hour",
    filters: { brightness: 0.04, saturation: 0.12 },
  },
  {
    id: "moonlight",
    name: "Moonlight",
    category: "cinematic",
    filters: { contrast: 0.1, saturation: -0.3, vignette: 0.4 },
    color: { temperature: -0.45, exposure: -0.45, lift: [0, 0.02, 0.06] },
  },
  {
    id: "epic-muted",
    name: "Muted epic",
    category: "cinematic",
    filters: { contrast: 0.22, saturation: -0.4, grain: 0.1, vignette: 0.3 },
    color: { temperature: 0.05 },
  },
  {
    id: "bleach-bypass",
    name: "Bleach bypass",
    category: "cinematic",
    lut: "bleach-bypass",
    filters: { contrast: 0.15, grain: 0.08 },
  },
  // Vintage
  {
    id: "faded-film",
    name: "Faded film",
    category: "vintage",
    lut: "film-fade",
    filters: { saturation: -0.15, grain: 0.18, vignette: 0.2 },
  },
  {
    id: "sepia-classic",
    name: "Classic sepia",
    category: "vintage",
    filters: { sepia: 0.85, contrast: 0.08, vignette: 0.35, grain: 0.12 },
  },
  {
    id: "seventies",
    name: "Seventies",
    category: "vintage",
    filters: { saturation: -0.05, sepia: 0.18, contrast: -0.05, grain: 0.2, vignette: 0.25 },
    color: { temperature: 0.35, tint: 0.1, lift: [0.04, 0.02, 0] },
  },
  {
    id: "instant-print",
    name: "Instant print",
    category: "vintage",
    filters: { brightness: 0.05, contrast: -0.08, saturation: -0.12, vignette: 0.3, grain: 0.1 },
    color: { temperature: 0.15, lift: [0.05, 0.04, 0.03] },
  },
  {
    id: "old-photo",
    name: "Old photo",
    category: "vintage",
    filters: { sepia: 0.6, saturation: -0.3, contrast: -0.1, vignette: 0.5, grain: 0.3 },
  },
  {
    id: "cross-process",
    name: "Cross process",
    category: "vintage",
    filters: { contrast: 0.25, saturation: 0.2, hue: 8 },
    color: { tint: -0.2, temperature: -0.1, gamma: [1.05, 0.95, 0.9] },
  },
  // Monochrome
  {
    id: "noir",
    name: "Noir",
    category: "mono",
    lut: "noir",
    filters: { vignette: 0.45, grain: 0.15 },
  },
  {
    id: "high-contrast-bw",
    name: "High contrast B&W",
    category: "mono",
    filters: { grayscale: 1, contrast: 0.45, brightness: -0.03 },
  },
  {
    id: "soft-bw",
    name: "Soft B&W",
    category: "mono",
    filters: { grayscale: 1, contrast: -0.1, brightness: 0.05 },
    color: { shadows: 0.2 },
  },
  {
    id: "silver",
    name: "Silver",
    category: "mono",
    filters: { grayscale: 1, contrast: 0.2, grain: 0.25 },
    color: { temperature: -0.1 },
  },
  {
    id: "cyanotype",
    name: "Cyanotype",
    category: "mono",
    filters: { grayscale: 1, contrast: 0.15 },
    color: { gain: [0.75, 0.95, 1.15], lift: [0, 0.02, 0.07] },
  },
  // Mood
  {
    id: "dreamy",
    name: "Dreamy",
    category: "mood",
    filters: { blur: 1.5, brightness: 0.1, saturation: -0.05, contrast: -0.12 },
    color: { highlights: 0.15, temperature: 0.1 },
  },
  {
    id: "night-vision",
    name: "Night vision",
    category: "mood",
    filters: { grayscale: 0.6, contrast: 0.3, grain: 0.4, vignette: 0.55 },
    color: { gain: [0.5, 1.4, 0.6], exposure: 0.2 },
  },
  {
    id: "cyberpunk",
    name: "Cyberpunk",
    category: "mood",
    filters: { contrast: 0.2, saturation: 0.25, hue: -12, vignette: 0.2 },
    color: { tint: 0.3, temperature: -0.2, gain: [1.1, 0.9, 1.2] },
  },
  {
    id: "vaporwave",
    name: "Vaporwave",
    category: "mood",
    filters: { saturation: 0.2, contrast: 0.05, hue: 20 },
    color: { tint: 0.35, temperature: -0.15, lift: [0.06, 0, 0.08] },
  },
  {
    id: "autumn",
    name: "Autumn",
    category: "mood",
    filters: { saturation: 0.12, contrast: 0.06 },
    color: { temperature: 0.4, tint: 0.08, shadows: 0.05 },
  },
  {
    id: "frost",
    name: "Frost",
    category: "mood",
    filters: { brightness: 0.06, saturation: -0.2, contrast: 0.05 },
    color: { temperature: -0.5, highlights: 0.1 },
  },
  {
    id: "dusty-rose",
    name: "Dusty rose",
    category: "mood",
    filters: { saturation: -0.12, contrast: -0.05, sepia: 0.1 },
    color: { tint: 0.2, temperature: 0.12, lift: [0.05, 0.02, 0.03] },
  },
  {
    id: "cold-steel",
    name: "Cold steel",
    category: "mood",
    lut: "cold-steel",
    filters: { contrast: 0.1, vignette: 0.2 },
  },
  // Vivid
  {
    id: "vivid-pop",
    name: "Vivid pop",
    category: "vivid",
    filters: { saturation: 0.45, contrast: 0.12, sharpen: 0.25 },
  },
  {
    id: "punchy",
    name: "Punchy",
    category: "vivid",
    filters: { saturation: 0.25, contrast: 0.3, sharpen: 0.3 },
    color: { highlights: -0.1, shadows: -0.1 },
  },
  {
    id: "pastel",
    name: "Pastel",
    category: "vivid",
    filters: { brightness: 0.12, saturation: -0.2, contrast: -0.15 },
    color: { shadows: 0.3, gamma: 0.9 },
  },
  {
    id: "fresh-green",
    name: "Fresh green",
    category: "vivid",
    filters: { saturation: 0.25, contrast: 0.08, hue: -6 },
    color: { temperature: 0.05, tint: -0.2 },
  },
] as const;

export function findLook(id: string): Look | undefined {
  return LOOKS.find((look) => look.id === id);
}

/** `neutral + (value - neutral) * amount`, the way a look's intensity scales each number. */
export function mixToward(neutral: number, value: number, amount: number): number {
  return neutral + (value - neutral) * amount;
}
