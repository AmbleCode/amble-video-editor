// Easing functions for keyframes and transitions. Stream C2 owns this file.
//
// Pure maths, no imports from the editor, so it runs in node tests, the render stages and
// the panel unchanged. Every function maps progress 0..1 to eased progress with
// f(0) = 0 and f(1) = 1 exactly; back and elastic overshoot in between, on purpose.
//
// Names follow common graphics terms: a family (quad, cubic, quart, quint, sine, expo,
// circ, back, elastic, bounce) with an `-in`, `-out` and `-in-out` form, plus `linear`,
// the CSS keywords (`ease-in`, `ease-out`, `ease-in-out`), `hold` (jump at the next
// keyframe), `steps` (n equal jumps) and `bezier` (CSS-style cubic-bezier control points).

export const EASING_NAMES = [
  "linear",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "hold",
  "bezier",
  "steps",
  "quad-in",
  "quad-out",
  "quad-in-out",
  "cubic-in",
  "cubic-out",
  "cubic-in-out",
  "quart-in",
  "quart-out",
  "quart-in-out",
  "quint-in",
  "quint-out",
  "quint-in-out",
  "sine-in",
  "sine-out",
  "sine-in-out",
  "expo-in",
  "expo-out",
  "expo-in-out",
  "circ-in",
  "circ-out",
  "circ-in-out",
  "back-in",
  "back-out",
  "back-in-out",
  "elastic-in",
  "elastic-out",
  "elastic-in-out",
  "bounce-in",
  "bounce-out",
  "bounce-in-out",
] as const;
export type EasingName = (typeof EASING_NAMES)[number];

export type BezierPoints = readonly [x1: number, y1: number, x2: number, y2: number];
export interface EasingParams {
  /** Control points for "bezier". Defaults to the CSS `ease` curve. */
  bezier?: BezierPoints | undefined;
  /** Step count for "steps" (1..32). Defaults to 4. */
  steps?: number | undefined;
}

export const DEFAULT_BEZIER: BezierPoints = [0.25, 0.1, 0.25, 1];
export const DEFAULT_STEPS = 4;
export const MAX_STEPS = 32;

export type EasingFunction = (t: number) => number;

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * CSS-style cubic bezier through (0,0) and (1,1). x is progress and y the eased value;
 * x1 and x2 are clamped to 0..1 so x(s) stays monotonic. Solved by Newton iteration with
 * a bisection fallback, accurate to about 1e-7 in x.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): EasingFunction {
  const ax = clamp01(x1);
  const bx = clamp01(x2);
  const cx = 3 * ax;
  const bxk = 3 * (bx - ax) - cx;
  const axk = 1 - cx - bxk;
  const cy = 3 * y1;
  const byk = 3 * (y2 - y1) - cy;
  const ayk = 1 - cy - byk;
  const sampleX = (s: number) => ((axk * s + bxk) * s + cx) * s;
  const sampleY = (s: number) => ((ayk * s + byk) * s + cy) * s;
  const slopeX = (s: number) => (3 * axk * s + 2 * bxk) * s + cx;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let index = 0; index < 8; index += 1) {
      const error = sampleX(s) - t;
      if (Math.abs(error) < 1e-9) return sampleY(s);
      const slope = slopeX(s);
      if (Math.abs(slope) < 1e-7) break;
      s -= error / slope;
    }
    let low = 0;
    let high = 1;
    s = t;
    for (let index = 0; index < 60; index += 1) {
      const error = sampleX(s) - t;
      if (Math.abs(error) < 1e-9) break;
      if (error > 0) high = s;
      else low = s;
      s = (low + high) / 2;
    }
    return sampleY(s);
  };
}

const BOUNCE_N = 7.5625;
const BOUNCE_D = 2.75;
function bounceOut(t: number): number {
  if (t < 1 / BOUNCE_D) return BOUNCE_N * t * t;
  if (t < 2 / BOUNCE_D) {
    const u = t - 1.5 / BOUNCE_D;
    return BOUNCE_N * u * u + 0.75;
  }
  if (t < 2.5 / BOUNCE_D) {
    const u = t - 2.25 / BOUNCE_D;
    return BOUNCE_N * u * u + 0.9375;
  }
  const u = t - 2.625 / BOUNCE_D;
  return BOUNCE_N * u * u + 0.984375;
}

const BACK = 1.70158;
const ELASTIC = (2 * Math.PI) / 3;

/** The "in" form of each family; out and in-out are derived from it by symmetry. */
const FAMILY_IN: Record<string, EasingFunction> = {
  quad: (t) => t * t,
  cubic: (t) => t * t * t,
  quart: (t) => t * t * t * t,
  quint: (t) => t * t * t * t * t,
  sine: (t) => 1 - Math.cos((t * Math.PI) / 2),
  expo: (t) => (t === 0 ? 0 : 2 ** (10 * t - 10)),
  circ: (t) => 1 - Math.sqrt(Math.max(0, 1 - t * t)),
  back: (t) => (BACK + 1) * t * t * t - BACK * t * t,
  elastic: (t) =>
    t === 0 ? 0 : t === 1 ? 1 : -(2 ** (10 * t - 10)) * Math.sin((t * 10 - 10.75) * ELASTIC),
  bounce: (t) => 1 - bounceOut(1 - t),
};

function outOf(easeIn: EasingFunction): EasingFunction {
  return (t) => 1 - easeIn(1 - t);
}
function inOutOf(easeIn: EasingFunction): EasingFunction {
  return (t) => (t < 0.5 ? easeIn(2 * t) / 2 : 1 - easeIn(2 * (1 - t)) / 2);
}

const CSS_EASE_IN = cubicBezier(0.42, 0, 1, 1);
const CSS_EASE_OUT = cubicBezier(0, 0, 0.58, 1);
const CSS_EASE_IN_OUT = cubicBezier(0.42, 0, 0.58, 1);

const FIXED: Record<string, EasingFunction> = { linear: (t) => t };
FIXED["ease-in"] = CSS_EASE_IN;
FIXED["ease-out"] = CSS_EASE_OUT;
FIXED["ease-in-out"] = CSS_EASE_IN_OUT;
FIXED.hold = () => 0;
for (const [family, easeIn] of Object.entries(FAMILY_IN)) {
  FIXED[`${family}-in`] = easeIn;
  FIXED[`${family}-out`] = outOf(easeIn);
  FIXED[`${family}-in-out`] = inOutOf(easeIn);
}

/** Returns the easing function for a name. Unknown names fall back to linear. */
export function easingFunction(name: string, params: EasingParams = {}): EasingFunction {
  let raw: EasingFunction;
  if (name === "bezier") {
    const [x1, y1, x2, y2] = params.bezier ?? DEFAULT_BEZIER;
    raw = cubicBezier(x1, y1, x2, y2);
  } else if (name === "steps") {
    const count = Math.max(1, Math.min(MAX_STEPS, Math.round(params.steps ?? DEFAULT_STEPS)));
    raw = (t) => Math.floor(t * count) / count;
  } else {
    raw = FIXED[name] ?? FIXED.linear!;
  }
  return (t) => {
    if (!(t > 0)) return 0;
    if (t >= 1) return 1;
    return raw(t);
  };
}

/** Eased progress for `t` (clamped to 0..1). */
export function ease(name: string, t: number, params: EasingParams = {}): number {
  return easingFunction(name, params)(clamp01(Number.isFinite(t) ? t : 0));
}

/** Human labels for the pickers, in EASING_NAMES order. */
export function easingLabel(name: string): string {
  if (name === "bezier") return "Custom bezier";
  if (name === "steps") return "Steps";
  if (name === "hold") return "Hold";
  return name
    .split("-")
    .join(" ")
    .replace(/^./, (letter) => letter.toUpperCase());
}
