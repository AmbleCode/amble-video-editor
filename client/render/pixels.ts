// Per-pixel maths for effects the canvas cannot express: blend-mode fallback, chroma key,
// mask coverage, grain and sharpen. All functions work on RGBA bytes (ImageData.data) and
// are pure, so they are tested without a canvas. Owner: stream C1.

import type { BlendMode } from "../../shared/features/composite";
import type { ClipChromaKey, ClipMask } from "../../shared/features/composite";
import type { DomCanvasContext } from "../dom";
import type { PixelEffect } from "./types";

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

// ---------------------------------------------------------------------------------
// Blend modes (formulas from the W3C Compositing and Blending spec, channels in 0..1)

type Rgb = [number, number, number];

const lum = (c: Rgb): number => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
function clipColor(c: Rgb): Rgb {
  const l = lum(c);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  let out: Rgb = c;
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n)) as Rgb;
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as Rgb;
  return out;
}
function setLum(c: Rgb, l: number): Rgb {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
}
const sat = (c: Rgb): number => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
function setSat(c: Rgb, s: number): Rgb {
  const order = [0, 1, 2].sort((a, b) => c[a]! - c[b]!);
  const [min, mid, max] = order as [number, number, number];
  const out: Rgb = [0, 0, 0];
  if (c[max]! > c[min]!) {
    out[mid] = ((c[mid]! - c[min]!) * s) / (c[max]! - c[min]!);
    out[max] = s;
  }
  return out;
}

function softLight(cb: number, cs: number): number {
  if (cs <= 0.5) return cb - (1 - 2 * cs) * cb * (1 - cb);
  const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
  return cb + (2 * cs - 1) * (d - cb);
}
const hardLight = (cb: number, cs: number): number =>
  cs <= 0.5 ? cb * 2 * cs : cb + (2 * cs - 1) - cb * (2 * cs - 1);

const SEPARABLE: Partial<Record<BlendMode, (cb: number, cs: number) => number>> = {
  multiply: (cb, cs) => cb * cs,
  screen: (cb, cs) => cb + cs - cb * cs,
  overlay: (cb, cs) => hardLight(cs, cb),
  darken: Math.min,
  lighten: Math.max,
  "color-dodge": (cb, cs) => (cb === 0 ? 0 : cs >= 1 ? 1 : Math.min(1, cb / (1 - cs))),
  "color-burn": (cb, cs) => (cb >= 1 ? 1 : cs <= 0 ? 0 : 1 - Math.min(1, (1 - cb) / cs)),
  "hard-light": hardLight,
  "soft-light": softLight,
  difference: (cb, cs) => Math.abs(cb - cs),
  exclusion: (cb, cs) => cb + cs - 2 * cb * cs,
  add: (cb, cs) => Math.min(1, cb + cs),
};

/** B(cb, cs) of the spec: the blended colour before alpha is mixed in. */
export function blendColors(mode: BlendMode, backdrop: Rgb, source: Rgb): Rgb {
  if (mode === "normal") return source;
  const separable = SEPARABLE[mode];
  if (separable) {
    return [
      separable(backdrop[0], source[0]),
      separable(backdrop[1], source[1]),
      separable(backdrop[2], source[2]),
    ];
  }
  switch (mode) {
    case "hue":
      return setLum(setSat(source, sat(backdrop)), lum(backdrop));
    case "saturation":
      return setLum(setSat(backdrop, sat(source)), lum(backdrop));
    case "color":
      return setLum(source, lum(backdrop));
    case "luminosity":
      return setLum(backdrop, lum(source));
    default:
      return source;
  }
}

/**
 * Composites `layer` (RGBA) over `backdrop` (RGBA, treated as opaque where alpha is 255)
 * with a blend mode and a layer alpha. Result is written into `backdrop`.
 */
export function blendOnto(
  backdrop: Uint8ClampedArray,
  layer: Uint8ClampedArray,
  mode: BlendMode,
  alpha = 1,
): void {
  const pixel: Rgb = [0, 0, 0];
  const top: Rgb = [0, 0, 0];
  for (let index = 0; index < backdrop.length; index += 4) {
    const as = (layer[index + 3]! / 255) * alpha;
    if (as <= 0) continue;
    const ab = backdrop[index + 3]! / 255;
    pixel[0] = backdrop[index]! / 255;
    pixel[1] = backdrop[index + 1]! / 255;
    pixel[2] = backdrop[index + 2]! / 255;
    top[0] = layer[index]! / 255;
    top[1] = layer[index + 1]! / 255;
    top[2] = layer[index + 2]! / 255;
    const blended = blendColors(mode, pixel, top);
    const ao = as + ab * (1 - as);
    for (let channel = 0; channel < 3; channel += 1) {
      // Cs' = (1 - ab) * Cs + ab * B(Cb, Cs), then source-over.
      const mixed = (1 - ab) * top[channel]! + ab * blended[channel]!;
      const value = ao > 0 ? (as * mixed + ab * (1 - as) * pixel[channel]!) / ao : 0;
      backdrop[index + channel] = Math.round(clamp01(value) * 255);
    }
    backdrop[index + 3] = Math.round(ao * 255);
  }
}

// ---------------------------------------------------------------------------------
// Chroma key

function chromaOf(r: number, g: number, b: number): [number, number] {
  // BT.601 Cb/Cr with channels in 0..1, range -0.5..0.5.
  return [-0.168736 * r - 0.331264 * g + 0.5 * b, 0.5 * r - 0.418688 * g - 0.081312 * b];
}

export function parseHex(color: string): Rgb {
  const value = Number.parseInt(color.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

export interface ChromaKeyPlan {
  cb: number;
  cr: number;
  /** Distance below which a pixel is fully keyed out. */
  inner: number;
  /** Distance above which a pixel is fully kept. */
  outer: number;
  spill: number;
  /** Unit vector of the key colour's chroma, for spill suppression. */
  direction: Rgb;
}

export function planChromaKey(key: ClipChromaKey): ChromaKeyPlan {
  const [r, g, b] = parseHex(key.color);
  const [cb, cr] = chromaOf(r, g, b);
  const mean = (r + g + b) / 3;
  const direction: Rgb = [r - mean, g - mean, b - mean];
  const length = Math.hypot(...direction) || 1;
  const inner = key.similarity * 0.5;
  return {
    cb,
    cr,
    inner,
    outer: inner + Math.max(0.0001, key.smoothness * 0.5),
    spill: key.spill,
    direction: [direction[0] / length, direction[1] / length, direction[2] / length],
  };
}

/** Alpha (0..1) a pixel keeps under the key: 0 on the key colour, 1 far from it. */
export function chromaKeyAlpha(plan: ChromaKeyPlan, r: number, g: number, b: number): number {
  const [cb, cr] = chromaOf(r, g, b);
  const distance = Math.hypot(cb - plan.cb, cr - plan.cr);
  if (distance <= plan.inner) return 0;
  if (distance >= plan.outer) return 1;
  const t = (distance - plan.inner) / (plan.outer - plan.inner);
  return t * t * (3 - 2 * t);
}

export function chromaKeyPixels(data: Uint8ClampedArray, key: ClipChromaKey): void {
  const plan = planChromaKey(key);
  const [dr, dg, db] = plan.direction;
  for (let index = 0; index < data.length; index += 4) {
    const r = data[index]! / 255;
    const g = data[index + 1]! / 255;
    const b = data[index + 2]! / 255;
    const keep = chromaKeyAlpha(plan, r, g, b);
    if (keep < 1) data[index + 3] = Math.round(data[index + 3]! * keep);
    if (plan.spill > 0 && keep > 0) {
      const mean = (r + g + b) / 3;
      const excess = Math.max(0, (r - mean) * dr + (g - mean) * dg + (b - mean) * db);
      const amount = plan.spill * excess;
      data[index] = Math.round(clamp01(r - amount * dr) * 255);
      data[index + 1] = Math.round(clamp01(g - amount * dg) * 255);
      data[index + 2] = Math.round(clamp01(b - amount * db) * 255);
    }
  }
}

// ---------------------------------------------------------------------------------
// Mask

/** Coverage (0..1) of a mask at pixel centre (px, py) in a width x height frame. */
export function maskCoverage(
  mask: ClipMask,
  width: number,
  height: number,
  px: number,
  py: number,
): number {
  const halfW = (mask.width * width) / 2;
  const halfH = (mask.height * height) / 2;
  const angle = (-mask.rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rx = px - mask.x * width;
  const ry = py - mask.y * height;
  const dx = rx * cos - ry * sin;
  const dy = rx * sin + ry * cos;
  let distance: number;
  if (mask.shape === "ellipse") {
    const k = Math.hypot(dx / halfW, dy / halfH);
    distance = (k - 1) * Math.min(halfW, halfH);
  } else {
    const radius = mask.shape === "rounded" ? mask.cornerRadius * Math.min(halfW, halfH) : 0;
    const qx = Math.abs(dx) - halfW + radius;
    const qy = Math.abs(dy) - halfH + radius;
    distance =
      Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
  }
  const soft = mask.feather * Math.min(halfW, halfH);
  let coverage: number;
  if (soft < 0.5) coverage = clamp01(0.5 - distance);
  else {
    const t = clamp01(0.5 - distance / (2 * soft));
    coverage = t * t * (3 - 2 * t);
  }
  return mask.invert ? 1 - coverage : coverage;
}

export function maskPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  mask: ClipMask,
): void {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4 + 3;
      if (data[index] === 0) continue;
      data[index] = Math.round(data[index]! * maskCoverage(mask, width, height, x + 0.5, y + 0.5));
    }
  }
}

// ---------------------------------------------------------------------------------
// Grain and sharpen

/** Deterministic noise in -0.5..0.5 for a pixel and frame seed. */
export function noiseAt(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) & 1023) / 1023 - 0.5;
}

export function grainPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
  seed: number,
): void {
  const strength = amount * 110;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      if (data[index + 3] === 0) continue;
      const delta = noiseAt(x, y, seed) * strength;
      data[index] = data[index]! + delta;
      data[index + 1] = data[index + 1]! + delta;
      data[index + 2] = data[index + 2]! + delta;
    }
  }
}

/** Unsharp-style 5-tap sharpen; `amount` 0..1 scales the kernel's centre boost. */
export function sharpenPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number,
): void {
  if (width < 3 || height < 3) return;
  const source = data.slice();
  const k = amount * 1.5;
  const stride = width * 4;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * stride + x * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        const at = index + channel;
        const around =
          source[at - 4]! + source[at + 4]! + source[at - stride]! + source[at + stride]!;
        data[at] = source[at]! + k * (4 * source[at]! - around) * 0.25;
      }
    }
  }
}

// ---------------------------------------------------------------------------------
// Effect constructors

/** A pixel effect that works on RGBA bytes; `apply` reads and writes the canvas itself. */
export function pixelEffect(
  id: string,
  run: (data: Uint8ClampedArray, width: number, height: number) => void,
): PixelEffect {
  return {
    id,
    pixels: run,
    apply(ctx: DomCanvasContext, width: number, height: number) {
      const image = ctx.getImageData(0, 0, width, height);
      run(image.data, width, height);
      ctx.putImageData(image, 0, 0);
    },
  };
}

/** Darkens toward the corners with a radial gradient drawn over existing pixels only. */
export function vignetteEffect(amount: number): PixelEffect {
  return {
    id: "vignette",
    apply(ctx, width, height) {
      const cx = width / 2;
      const cy = height / 2;
      const outer = Math.hypot(cx, cy);
      const gradient = ctx.createRadialGradient(cx, cy, outer * 0.3, cx, cy, outer);
      gradient.addColorStop(0, "rgba(0,0,0,0)");
      gradient.addColorStop(0.55, `rgba(0,0,0,${(amount * 0.2).toFixed(4)})`);
      gradient.addColorStop(1, `rgba(0,0,0,${amount.toFixed(4)})`);
      ctx.save();
      ctx.globalCompositeOperation = "source-atop";
      ctx.globalAlpha = 1;
      ctx.filter = "none";
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    },
  };
}
