// Stream E: text animation presets as pure functions. Original work: the curves are
// common easing shapes written for this editor; nothing here is copied from another project.
//
// `textAnimationFrame(preset, progress, info)` answers: for a preset that is `progress`
// (0 = hidden/not started, 1 = settled) through its in (or out) animation, how should the
// text block be drawn? The renderer reads the answer; it never needs to know which preset
// produced it. Distances are in "em" (multiples of the font size) so they scale with the
// text and with the project resolution.

export const TEXT_ANIMATION_PRESETS = [
  "none",
  "fade",
  "slide-up",
  "slide-down",
  "slide-left",
  "slide-right",
  "pop",
  "typewriter",
  "word-by-word",
  "bounce",
  "blur-in",
  "zoom-in",
  "zoom-out",
  "drop",
  "elastic",
  "spin-in",
  "flip",
  "wipe",
  "shake",
  "tracking",
  "skew-in",
] as const;
export type TextAnimationPresetId = (typeof TEXT_ANIMATION_PRESETS)[number];

/** What to draw at one instant. Neutral values mean "draw normally". */
export interface TextAnimationFrame {
  /** Multiplies the clip alpha. */
  alpha: number;
  /** Offset in em; +x is right, +y is down. */
  dx: number;
  dy: number;
  scaleX: number;
  scaleY: number;
  /** Degrees clockwise about the block centre. */
  rotate: number;
  /** Horizontal shear factor (tangent), applied about the block centre. */
  skew: number;
  /** Gaussian blur radius in em. */
  blur: number;
  /** Extra letter spacing in em. */
  spacing: number;
  /** Number of characters of the text to show; null means all of them. */
  visibleChars: number | null;
  /** Fraction of the block width revealed left to right; null means all of it. */
  wipe: number | null;
}

export interface TextAnimationInfo {
  /** Characters in the whole text (newlines count; they are never "shown" anyway). */
  chars: number;
  /** Index just after the last character of each word, ascending. */
  wordEnds: readonly number[];
}

export const NEUTRAL_TEXT_FRAME: TextAnimationFrame = Object.freeze({
  alpha: 1,
  dx: 0,
  dy: 0,
  scaleX: 1,
  scaleY: 1,
  rotate: 0,
  skew: 0,
  blur: 0,
  spacing: 0,
  visibleChars: null,
  wipe: null,
});

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

const easeOutCubic = (p: number) => 1 - Math.pow(1 - p, 3);
const easeOutQuart = (p: number) => 1 - Math.pow(1 - p, 4);
const easeInOutSine = (p: number) => (1 - Math.cos(Math.PI * p)) / 2;
const easeOutBack = (p: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
};
const easeOutElastic = (p: number) => {
  if (p === 0 || p === 1) return p;
  const c4 = (2 * Math.PI) / 3;
  return Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * c4) + 1;
};
const easeOutBounce = (p: number) => {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (p < 1 / d1) return n1 * p * p;
  if (p < 2 / d1) return n1 * (p -= 1.5 / d1) * p + 0.75;
  if (p < 2.5 / d1) return n1 * (p -= 2.25 / d1) * p + 0.9375;
  return n1 * (p -= 2.625 / d1) * p + 0.984375;
};

function frame(patch: Partial<TextAnimationFrame>): TextAnimationFrame {
  return { ...NEUTRAL_TEXT_FRAME, ...patch };
}

/** Pure curve for one preset at `progress` in [0, 1]. Progress 1 is always the settled look. */
export function textAnimationFrame(
  preset: TextAnimationPresetId,
  progressInput: number,
  info: TextAnimationInfo,
): TextAnimationFrame {
  const p = clamp01(progressInput);
  if (preset === "none" || p >= 1) return NEUTRAL_TEXT_FRAME;
  const e = easeOutCubic(p);
  switch (preset) {
    case "fade":
      return frame({ alpha: p });
    case "slide-up":
      return frame({ alpha: e, dy: (1 - e) * 1.2 });
    case "slide-down":
      return frame({ alpha: e, dy: -(1 - e) * 1.2 });
    case "slide-left":
      return frame({ alpha: e, dx: (1 - e) * 2.5 });
    case "slide-right":
      return frame({ alpha: e, dx: -(1 - e) * 2.5 });
    case "pop": {
      const scale = Math.max(0, easeOutBack(p));
      return frame({ alpha: clamp01(p * 4), scaleX: scale, scaleY: scale });
    }
    case "typewriter":
      return frame({ visibleChars: Math.floor(p * info.chars + 1e-9) });
    case "word-by-word": {
      const words = info.wordEnds.length;
      const shown = Math.min(words, Math.ceil(p * words - 1e-9));
      return frame({ visibleChars: shown <= 0 ? 0 : (info.wordEnds[shown - 1] ?? info.chars) });
    }
    case "bounce":
      return frame({ alpha: clamp01(p * 5), dy: -(1 - easeOutBounce(p)) * 3 });
    case "blur-in":
      return frame({ alpha: e, blur: (1 - e) * 0.45 });
    case "zoom-in": {
      const scale = 0.3 + 0.7 * e;
      return frame({ alpha: e, scaleX: scale, scaleY: scale });
    }
    case "zoom-out": {
      const scale = 1 + (1 - e) * 1.2;
      return frame({ alpha: e, scaleX: scale, scaleY: scale });
    }
    case "drop":
      return frame({ alpha: clamp01(p * 8), dy: -(1 - p * p) * 3 });
    case "elastic": {
      const scale = Math.max(0, easeOutElastic(p));
      return frame({ alpha: clamp01(p * 8), scaleX: scale, scaleY: scale });
    }
    case "spin-in": {
      const scale = 0.4 + 0.6 * e;
      return frame({ alpha: e, rotate: -(1 - e) * 180, scaleX: scale, scaleY: scale });
    }
    case "flip":
      return frame({ alpha: clamp01(p * 3), scaleY: Math.max(0.001, e) });
    case "wipe":
      return frame({ wipe: easeInOutSine(p) });
    case "shake":
      return frame({ alpha: clamp01(p * 6), dx: Math.sin(p * Math.PI * 10) * (1 - p) * 0.3 });
    case "tracking":
      return frame({ alpha: e, spacing: (1 - easeOutQuart(p)) * 0.45 });
    case "skew-in":
      return frame({ alpha: e, skew: (1 - e) * 0.6, dx: -(1 - e) * 1.5 });
  }
}

export interface TextAnimationSetting {
  preset: TextAnimationPresetId;
  /** Seconds the in animation (and the out animation, when set) takes. */
  duration: number;
  out?: TextAnimationPresetId | undefined;
}

/**
 * Which preset and progress applies `clipTime` seconds into a clip that lasts
 * `clipDuration` seconds. The in animation runs first; an `out` preset (when set and not
 * "none") runs over the last `duration` seconds in reverse, so "typewriter" out deletes
 * characters. When the in and out spans would overlap each gets at most half the clip.
 */
export function textAnimationAt(
  setting: TextAnimationSetting | undefined,
  clipTime: number,
  clipDuration: number,
  info: TextAnimationInfo,
): TextAnimationFrame {
  if (!setting) return NEUTRAL_TEXT_FRAME;
  const hasOut = !!setting.out && setting.out !== "none";
  const hasIn = setting.preset !== "none";
  if (!hasIn && !hasOut) return NEUTRAL_TEXT_FRAME;
  const limit = hasIn && hasOut ? clipDuration / 2 : clipDuration;
  const span = Math.max(0.001, Math.min(setting.duration, limit));
  if (hasOut && clipTime > clipDuration - span) {
    return textAnimationFrame(setting.out!, (clipDuration - clipTime) / span, info);
  }
  if (!hasIn) return NEUTRAL_TEXT_FRAME;
  return textAnimationFrame(setting.preset, clipTime / span, info);
}

/** Index just after each word (a maximal run of non-whitespace characters). */
export function wordEnds(text: string): number[] {
  const ends: number[] = [];
  const pattern = /\S+/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    ends.push(match.index + match[0].length);
  }
  return ends;
}

export function textAnimationInfo(text: string): TextAnimationInfo {
  return { chars: text.length, wordEnds: wordEnds(text) };
}
