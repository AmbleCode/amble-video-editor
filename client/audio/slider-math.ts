// Pure maths for the inspector's sliders and the fade strip, kept out of the React file so
// it can be tested without a renderer.

import { curveValueAt, fadeCurve } from "./curve";

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Position along the track (0..1) to a stepped value inside [min, max]. */
export function valueFromRatio(ratio: number, min: number, max: number, step: number): number {
  const raw = min + clamp(ratio, 0, 1) * (max - min);
  const snapped = step > 0 ? Math.round((raw - min) / step) * step + min : raw;
  const decimals = step > 0 && step < 1 ? Math.min(6, Math.ceil(-Math.log10(step))) : 3;
  return clamp(Number(snapped.toFixed(decimals)), min, max);
}

export function ratioFromValue(value: number, min: number, max: number): number {
  return max === min ? 0 : clamp((value - min) / (max - min), 0, 1);
}

/** Parses typed text ("-6", "6 dB", "0.5s"); null when it is not a finite number. Clamped. */
export function parseTyped(text: string, min: number, max: number, unit = ""): number | null {
  let trimmed = text.trim();
  if (unit && trimmed.endsWith(unit)) trimmed = trimmed.slice(0, -unit.length);
  trimmed = trimmed.trim().replace(/db$/i, "").replace(/s$/i, "").replace(/%$/, "").trim();
  if (trimmed === "" || !/^[+-]?\d*\.?\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? clamp(value, min, max) : null;
}

/** Heights (0..1) of `count` bars showing the fade envelope over a clip of `duration` seconds. */
export function envelopeBars(input: {
  duration: number;
  fadeIn: number;
  fadeOut: number;
  count: number;
}): number[] {
  const { duration, count } = input;
  if (!(duration > 0) || count <= 0) return [];
  const curve = fadeCurve({ start: 0, duration, fadeIn: input.fadeIn, fadeOut: input.fadeOut });
  const bars: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const time = ((index + 0.5) / count) * duration;
    bars.push(curve ? curveValueAt(curve, time) : 1);
  }
  return bars;
}

/** "-6.0 dB", "0.25 s", "+3.0 dB" style labels. */
export function formatValue(value: number, unit: string, digits = 1): string {
  const text = Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(digits);
  if (unit === "dB" && value > 0) return `+${text} ${unit}`;
  return unit ? `${text} ${unit}` : text;
}
