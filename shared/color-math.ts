// Pure colour maths for the colour grade: tone tables, curves, HSL bands, 3D LUTs and the
// `.cube` parser. No DOM, no node APIs, so it runs in the panel, the server and tests.
// Original Amble code; the formulas are common colour-science definitions.

import type { ClipColor } from "./features/color";

export interface CurvePoint {
  x: number;
  y: number;
}

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

// ---------------------------------------------------------------------------------
// Curves

/** True when the control points are the identity line (or fewer than two points). */
export function isIdentityCurve(points: readonly CurvePoint[] | undefined): boolean {
  if (!points || points.length < 2) return true;
  return points.every((point) => Math.abs(point.x - point.y) < 1e-6);
}

/**
 * 256-entry lookup for a curve through the given control points. Uses monotone cubic
 * (Fritsch-Carlson) interpolation so a curve never overshoots between points. Points are
 * sorted by x; the curve is flat before the first and after the last point.
 */
export function curveTable(points: readonly CurvePoint[] | undefined): Uint8Array {
  const table = new Uint8Array(256);
  if (!points || points.length < 2) {
    for (let index = 0; index < 256; index += 1) table[index] = index;
    return table;
  }
  const sorted = [...points].sort((a, b) => a.x - b.x);
  // Collapse duplicate x values (keep the last) so slopes are finite.
  const pts: CurvePoint[] = [];
  for (const point of sorted) {
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.x - point.x) < 1e-6) pts[pts.length - 1] = point;
    else pts.push({ x: clamp01(point.x), y: clamp01(point.y) });
  }
  const count = pts.length;
  if (count < 2) {
    const flat = Math.round(pts[0]!.y * 255);
    table.fill(flat);
    return table;
  }
  const delta: number[] = [];
  const slope: number[] = Array<number>(count).fill(0);
  for (let index = 0; index < count - 1; index += 1) {
    delta.push((pts[index + 1]!.y - pts[index]!.y) / (pts[index + 1]!.x - pts[index]!.x));
  }
  slope[0] = delta[0]!;
  slope[count - 1] = delta[count - 2]!;
  for (let index = 1; index < count - 1; index += 1) {
    slope[index] =
      delta[index - 1]! * delta[index]! <= 0 ? 0 : (delta[index - 1]! + delta[index]!) / 2;
  }
  for (let index = 0; index < count - 1; index += 1) {
    if (delta[index] === 0) {
      slope[index] = 0;
      slope[index + 1] = 0;
      continue;
    }
    const a = slope[index]! / delta[index]!;
    const b = slope[index + 1]! / delta[index]!;
    const magnitude = a * a + b * b;
    if (magnitude > 9) {
      const scale = 3 / Math.sqrt(magnitude);
      slope[index] = scale * a * delta[index]!;
      slope[index + 1] = scale * b * delta[index]!;
    }
  }
  let segment = 0;
  for (let index = 0; index < 256; index += 1) {
    const x = index / 255;
    let value: number;
    if (x <= pts[0]!.x) value = pts[0]!.y;
    else if (x >= pts[count - 1]!.x) value = pts[count - 1]!.y;
    else {
      while (segment < count - 2 && x > pts[segment + 1]!.x) segment += 1;
      const p0 = pts[segment]!;
      const p1 = pts[segment + 1]!;
      const span = p1.x - p0.x;
      const t = (x - p0.x) / span;
      const t2 = t * t;
      const t3 = t2 * t;
      value =
        (2 * t3 - 3 * t2 + 1) * p0.y +
        (t3 - 2 * t2 + t) * span * slope[segment]! +
        (-2 * t3 + 3 * t2) * p1.y +
        (t3 - t2) * span * slope[segment + 1]!;
    }
    table[index] = Math.round(clamp01(value) * 255);
  }
  return table;
}

// ---------------------------------------------------------------------------------
// Tone tables

export interface ToneParams {
  exposure: number;
  temperature: number;
  tint: number;
  highlights: number;
  shadows: number;
  lift: number;
  gamma: number;
  gain: number;
}

/** One channel value through the tone chain: exposure, white balance, shadows/highlights, lift/gamma/gain. */
export function toneChannel(value: number, channel: "r" | "g" | "b", p: ToneParams): number {
  let v = value * Math.pow(2, p.exposure);
  // White balance: warm raises red and lowers blue; tint moves green against magenta.
  if (channel === "r") v *= 1 + 0.3 * p.temperature + 0.1 * p.tint;
  else if (channel === "b") v *= 1 - 0.3 * p.temperature + 0.1 * p.tint;
  else v *= 1 - 0.2 * p.tint;
  v = clamp01(v);
  // Shadows lift the darks, highlights push the lights (negative values recover them).
  v += p.shadows * 0.3 * (1 - v) * (1 - v);
  v += p.highlights * 0.3 * v * v;
  v = clamp01(v);
  v = clamp01(p.gain * (v + p.lift * (1 - v)));
  return p.gamma === 1 ? v : Math.pow(v, 1 / p.gamma);
}

export interface HslEntry {
  band: string;
  hue: number;
  saturation: number;
  luminance: number;
}

/** Centre hue (degrees) of each band, matching `HSL_BANDS` in features/color.ts. */
export const HSL_BAND_CENTERS: Record<string, number> = {
  red: 0,
  orange: 30,
  yellow: 60,
  green: 120,
  aqua: 180,
  blue: 240,
  purple: 270,
  magenta: 300,
};
const HSL_BAND_WIDTH = 45;

export interface HslTables {
  /** Hue shift in degrees per whole degree of source hue. */
  hue: Float32Array;
  /** Saturation multiplier per degree. */
  sat: Float32Array;
  /** Lightness offset per degree. */
  lum: Float32Array;
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export function buildHslTables(entries: readonly HslEntry[] | undefined): HslTables | null {
  const active = (entries ?? []).filter(
    (entry) => entry.hue !== 0 || entry.saturation !== 0 || entry.luminance !== 0,
  );
  if (active.length === 0) return null;
  const hue = new Float32Array(360);
  const sat = new Float32Array(360).fill(1);
  const lum = new Float32Array(360);
  for (let degree = 0; degree < 360; degree += 1) {
    for (const entry of active) {
      const centre = HSL_BAND_CENTERS[entry.band];
      if (centre === undefined) continue;
      const weight = Math.max(0, 1 - hueDistance(degree, centre) / HSL_BAND_WIDTH);
      if (weight === 0) continue;
      hue[degree]! += weight * entry.hue * 30;
      sat[degree]! += weight * entry.saturation;
      lum[degree]! += weight * entry.luminance * 0.25;
    }
  }
  return { hue, sat, lum };
}

// ---------------------------------------------------------------------------------
// 3D LUT

export const LUT_MIN_SIZE = 2;
/** Largest table stored in a project. Bigger `.cube` files are resampled down to this. */
export const LUT_MAX_SIZE = 17;
/** Largest `.cube` size accepted for import (before resampling). */
export const LUT_IMPORT_MAX_SIZE = 65;
export const LUT_IMPORT_MAX_CHARS = 8_000_000;

/** A 3D colour table. `data` holds `size^3` RGB triples in 0..1, red index varying fastest. */
export interface Lut3D {
  size: number;
  data: Float32Array;
}

function lutError(code: string): never {
  throw new Error(code);
}

interface CubeState {
  size: number;
  title: string | null;
  domainMin: number[];
  domainMax: number[];
  data: Float32Array | null;
  filled: number;
}

function applyCubeKeyword(line: string, state: CubeState) {
  const [keyword = "", ...rest] = line.split(/\s+/);
  if (keyword === "TITLE") {
    state.title = rest.join(" ").replace(/^"|"$/g, "").slice(0, 80) || null;
  } else if (keyword === "LUT_3D_SIZE") {
    state.size = Number(rest[0]);
    if (!Number.isInteger(state.size) || state.size < LUT_MIN_SIZE)
      lutError("VIDEO_EDITOR_LUT_INVALID");
    if (state.size > LUT_IMPORT_MAX_SIZE) lutError("VIDEO_EDITOR_LUT_TOO_LARGE");
    state.data = new Float32Array(state.size * state.size * state.size * 3);
  } else if (keyword === "LUT_1D_SIZE") {
    lutError("VIDEO_EDITOR_LUT_INVALID");
  } else if (keyword === "DOMAIN_MIN" || keyword === "DOMAIN_MAX") {
    const values = rest.slice(0, 3).map(Number);
    if (values.length !== 3 || values.some((value) => !Number.isFinite(value)))
      lutError("VIDEO_EDITOR_LUT_INVALID");
    if (keyword === "DOMAIN_MIN") state.domainMin = values;
    else state.domainMax = values;
  }
}

function appendCubeRow(line: string, state: CubeState) {
  const data = state.data;
  if (!data) lutError("VIDEO_EDITOR_LUT_INVALID");
  const parts = line.split(/\s+/);
  if (parts.length < 3 || state.filled + 3 > data.length) lutError("VIDEO_EDITOR_LUT_INVALID");
  for (let channel = 0; channel < 3; channel += 1) {
    const value = Number(parts[channel]);
    if (!Number.isFinite(value)) lutError("VIDEO_EDITOR_LUT_INVALID");
    const lo = state.domainMin[channel]!;
    const span = state.domainMax[channel]! - lo;
    data[state.filled + channel] = clamp01(span > 0 ? (value - lo) / span : value);
  }
  state.filled += 3;
}

/**
 * Parses an Adobe/Resolve `.cube` file with a 3D table. Rejects 1D tables, malformed
 * files and tables larger than LUT_IMPORT_MAX_SIZE with VIDEO_EDITOR_LUT_* codes.
 * DOMAIN_MIN/MAX are honoured by rescaling values into 0..1.
 */
export function parseCube(text: string): { title: string | null; lut: Lut3D } {
  if (text.length > LUT_IMPORT_MAX_CHARS) lutError("VIDEO_EDITOR_LUT_TOO_LARGE");
  const state: CubeState = {
    size: 0,
    title: null,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    data: null,
    filled: 0,
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const first = line.charCodeAt(0);
    const numeric = (first >= 48 && first <= 57) || first === 45 || first === 43 || first === 46;
    if (numeric) appendCubeRow(line, state);
    else applyCubeKeyword(line, state);
  }
  if (!state.data || state.size === 0 || state.filled !== state.data.length)
    lutError("VIDEO_EDITOR_LUT_INVALID");
  return { title: state.title, lut: { size: state.size, data: state.data } };
}

/** Trilinear lookup. Writes the result into `out` (3 floats in 0..1). */
export function sampleLut(
  lut: Lut3D,
  r: number,
  g: number,
  b: number,
  out: Float32Array | number[],
): void {
  const max = lut.size - 1;
  const fr = clamp01(r) * max;
  const fg = clamp01(g) * max;
  const fb = clamp01(b) * max;
  const r0 = Math.min(max - 1, Math.floor(fr));
  const g0 = Math.min(max - 1, Math.floor(fg));
  const b0 = Math.min(max - 1, Math.floor(fb));
  const tr = fr - r0;
  const tg = fg - g0;
  const tb = fb - b0;
  const size = lut.size;
  const data = lut.data;
  const stride = size * 3;
  const plane = size * stride;
  const base = b0 * plane + g0 * stride + r0 * 3;
  for (let channel = 0; channel < 3; channel += 1) {
    const c000 = data[base + channel]!;
    const c100 = data[base + 3 + channel]!;
    const c010 = data[base + stride + channel]!;
    const c110 = data[base + stride + 3 + channel]!;
    const c001 = data[base + plane + channel]!;
    const c101 = data[base + plane + 3 + channel]!;
    const c011 = data[base + plane + stride + channel]!;
    const c111 = data[base + plane + stride + 3 + channel]!;
    const c00 = c000 + (c100 - c000) * tr;
    const c10 = c010 + (c110 - c010) * tr;
    const c01 = c001 + (c101 - c001) * tr;
    const c11 = c011 + (c111 - c011) * tr;
    const c0 = c00 + (c10 - c00) * tg;
    const c1 = c01 + (c11 - c01) * tg;
    out[channel] = c0 + (c1 - c0) * tb;
  }
}

/** Resamples a table to `size` points per axis with trilinear interpolation. */
export function resampleLut(lut: Lut3D, size: number): Lut3D {
  if (lut.size === size) return lut;
  const data = new Float32Array(size * size * size * 3);
  const out = [0, 0, 0];
  let offset = 0;
  const max = size - 1;
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        sampleLut(lut, r / max, g / max, b / max, out);
        data[offset] = out[0]!;
        data[offset + 1] = out[1]!;
        data[offset + 2] = out[2]!;
        offset += 3;
      }
    }
  }
  return { size, data };
}

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64Text(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index]!;
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    out += BASE64_CHARS[a >> 2]!;
    out += BASE64_CHARS[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    out += b === undefined ? "=" : BASE64_CHARS[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    out += c === undefined ? "=" : BASE64_CHARS[c & 63]!;
  }
  return out;
}

export function base64TextToBytes(text: string): Uint8Array | null {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const bytes = new Uint8Array((text.length / 4) * 3 - padding);
  let out = 0;
  for (let index = 0; index < text.length; index += 4) {
    const v0 = BASE64_CHARS.indexOf(text[index]!);
    const v1 = BASE64_CHARS.indexOf(text[index + 1]!);
    const v2 = text[index + 2] === "=" ? 0 : BASE64_CHARS.indexOf(text[index + 2]!);
    const v3 = text[index + 3] === "=" ? 0 : BASE64_CHARS.indexOf(text[index + 3]!);
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (out < bytes.length) bytes[out++] = (triple >> 16) & 255;
    if (out < bytes.length) bytes[out++] = (triple >> 8) & 255;
    if (out < bytes.length) bytes[out++] = triple & 255;
  }
  return bytes;
}

/** Length of the base64 text for a stored table of `size` points per axis. */
export function lutBase64Length(size: number): number {
  return Math.ceil((size * size * size * 3) / 3) * 4;
}

/** Quantises a table to 8 bits per channel and encodes it for storage in the project. */
export function encodeLut(lut: Lut3D): { size: number; data: string } {
  const bytes = new Uint8Array(lut.data.length);
  for (let index = 0; index < bytes.length; index += 1)
    bytes[index] = Math.round(clamp01(lut.data[index]!) * 255);
  return { size: lut.size, data: bytesToBase64Text(bytes) };
}

/** Decodes a stored table, or null when the text does not match `size`. */
export function decodeLut(size: number, data: string): Lut3D | null {
  if (!Number.isInteger(size) || size < LUT_MIN_SIZE || size > LUT_MAX_SIZE) return null;
  const bytes = base64TextToBytes(data);
  if (!bytes || bytes.length !== size * size * size * 3) return null;
  const floats = new Float32Array(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) floats[index] = bytes[index]! / 255;
  return { size, data: floats };
}

/** Parse, resample to the stored size and encode in one step (used by the panel import). */
export function importCube(text: string): { name: string | null; size: number; data: string } {
  const { title, lut } = parseCube(text);
  const stored = encodeLut(resampleLut(lut, Math.min(lut.size, LUT_MAX_SIZE)));
  return { name: title, size: stored.size, data: stored.data };
}

// ---------------------------------------------------------------------------------
// Built-in LUTs: small generated tables so no binary asset ships.

type RgbFn = (r: number, g: number, b: number) => [number, number, number];

const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const smooth = (x: number): number => x * x * (3 - 2 * x);

export const BUILTIN_LUTS: readonly { id: string; name: string; fn: RgbFn }[] = [
  {
    id: "teal-orange",
    name: "Teal and orange",
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      const warm = smooth(l);
      return [
        clamp01(r + 0.12 * warm - 0.04 * (1 - warm)),
        clamp01(g + 0.02 * warm + 0.03 * (1 - warm)),
        clamp01(b - 0.1 * warm + 0.1 * (1 - warm)),
      ];
    },
  },
  {
    id: "film-fade",
    name: "Faded film",
    fn: (r, g, b) => [0.06 + r * 0.9, 0.05 + g * 0.88, 0.08 + b * 0.84],
  },
  {
    id: "cold-steel",
    name: "Cold steel",
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      return [
        clamp01(l * 0.5 + r * 0.45 - 0.03),
        clamp01(l * 0.5 + g * 0.5),
        clamp01(l * 0.5 + b * 0.55 + 0.05),
      ];
    },
  },
  {
    id: "golden-hour",
    name: "Golden hour",
    fn: (r, g, b) => [clamp01(r * 1.08 + 0.03), clamp01(g * 1.02), clamp01(b * 0.82)],
  },
  {
    id: "noir",
    name: "Noir",
    fn: (r, g, b) => {
      const l = clamp01((luma(r, g, b) - 0.5) * 1.35 + 0.5);
      return [l, l, l];
    },
  },
  {
    id: "bleach-bypass",
    name: "Bleach bypass",
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      const mix = (c: number) => clamp01((c * 0.5 + l * 0.5 - 0.5) * 1.3 + 0.5);
      return [mix(r), mix(g), mix(b)];
    },
  },
];

const builtinCache = new Map<string, Lut3D>();

/** The table for a built-in LUT id, or null for an unknown id. */
export function builtinLut(id: string): Lut3D | null {
  const cached = builtinCache.get(id);
  if (cached) return cached;
  const entry = BUILTIN_LUTS.find((candidate) => candidate.id === id);
  if (!entry) return null;
  const size = LUT_MAX_SIZE;
  const data = new Float32Array(size * size * size * 3);
  let offset = 0;
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) {
        const [or, og, ob] = entry.fn(r / (size - 1), g / (size - 1), b / (size - 1));
        data[offset] = clamp01(or);
        data[offset + 1] = clamp01(og);
        data[offset + 2] = clamp01(ob);
        offset += 3;
      }
    }
  }
  const lut = { size, data };
  builtinCache.set(id, lut);
  return lut;
}

/** The table behind a stored `color.lut` (built-in id or embedded data), or null. */
export function lutForColor(lut: NonNullable<ClipColor["lut"]>): Lut3D | null {
  if (lut.data && lut.size) return decodeLut(lut.size, lut.data);
  return builtinLut(lut.id);
}

// ---------------------------------------------------------------------------------
// The whole grade

export interface Grade {
  r: Uint8Array;
  g: Uint8Array;
  b: Uint8Array;
  hsl: HslTables | null;
  lut: Lut3D | null;
  lutIntensity: number;
}

function isToneNeutral(color: ClipColor): boolean {
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  return (
    same(color.temperature, 0) &&
    same(color.tint, 0) &&
    same(color.exposure, 0) &&
    same(color.highlights, 0) &&
    same(color.shadows, 0) &&
    (["r", "g", "b"] as const).every(
      (channel) =>
        same(color.lift[channel], 0) &&
        same(color.gamma[channel], 1) &&
        same(color.gain[channel], 1),
    )
  );
}

/** True when the grade changes nothing (the render stage then adds no effect). */
export function isNeutralColor(color: ClipColor): boolean {
  return (
    isToneNeutral(color) &&
    isIdentityCurve(color.curves?.master) &&
    isIdentityCurve(color.curves?.r) &&
    isIdentityCurve(color.curves?.g) &&
    isIdentityCurve(color.curves?.b) &&
    !buildHslTables(color.hsl) &&
    !color.lut
  );
}

/** Builds the per-frame lookup tables for a colour grade. Returns null when neutral. */
export function buildGrade(color: ClipColor): Grade | null {
  if (isNeutralColor(color)) return null;
  const master = curveTable(color.curves?.master);
  const curves = {
    r: curveTable(color.curves?.r),
    g: curveTable(color.curves?.g),
    b: curveTable(color.curves?.b),
  };
  const tables = { r: new Uint8Array(256), g: new Uint8Array(256), b: new Uint8Array(256) };
  for (const channel of ["r", "g", "b"] as const) {
    const params: ToneParams = {
      exposure: color.exposure,
      temperature: color.temperature,
      tint: color.tint,
      highlights: color.highlights,
      shadows: color.shadows,
      lift: color.lift[channel],
      gamma: color.gamma[channel],
      gain: color.gain[channel],
    };
    const table = tables[channel];
    for (let index = 0; index < 256; index += 1) {
      const toned = Math.round(toneChannel(index / 255, channel, params) * 255);
      table[index] = curves[channel][master[toned]!]!;
    }
  }
  const lut = color.lut ? lutForColor(color.lut) : null;
  return {
    ...tables,
    hsl: buildHslTables(color.hsl),
    lut,
    lutIntensity: color.lut?.intensity ?? 1,
  };
}

/** Same grade for one RGB pixel (0..255 in, 0..255 out). Used by tests and small previews. */
export function gradePixel(
  grade: Grade,
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  let nr = grade.r[r]!;
  let ng = grade.g[g]!;
  let nb = grade.b[b]!;
  if (grade.hsl) [nr, ng, nb] = adjustHsl(grade.hsl, nr, ng, nb);
  if (grade.lut) {
    const out = [0, 0, 0];
    sampleLut(grade.lut, nr / 255, ng / 255, nb / 255, out);
    const k = grade.lutIntensity;
    nr = Math.round(nr + (out[0]! * 255 - nr) * k);
    ng = Math.round(ng + (out[1]! * 255 - ng) * k);
    nb = Math.round(nb + (out[2]! * 255 - nb) * k);
  }
  return [nr, ng, nb];
}

/** Applies the HSL band adjustment to one pixel (0..255 channels). */
export function adjustHsl(
  tables: HslTables,
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const max = Math.max(rf, gf, bf);
  const min = Math.min(rf, gf, bf);
  const delta = max - min;
  if (delta < 1e-6) return [r, g, b];
  const lightness = (max + min) / 2;
  const saturation = delta / (1 - Math.abs(2 * lightness - 1) || 1e-6);
  let hue: number;
  if (max === rf) hue = ((gf - bf) / delta) % 6;
  else if (max === gf) hue = (bf - rf) / delta + 2;
  else hue = (rf - gf) / delta + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  const index = Math.min(359, Math.floor(hue));
  const nh = (hue + tables.hue[index]! + 360) % 360;
  const ns = clamp01(saturation * tables.sat[index]!);
  const nl = clamp01(lightness + tables.lum[index]!);
  const chroma = (1 - Math.abs(2 * nl - 1)) * ns;
  const x = chroma * (1 - Math.abs(((nh / 60) % 2) - 1));
  const m = nl - chroma / 2;
  let rr = 0;
  let gg = 0;
  let bb = 0;
  if (nh < 60) [rr, gg, bb] = [chroma, x, 0];
  else if (nh < 120) [rr, gg, bb] = [x, chroma, 0];
  else if (nh < 180) [rr, gg, bb] = [0, chroma, x];
  else if (nh < 240) [rr, gg, bb] = [0, x, chroma];
  else if (nh < 300) [rr, gg, bb] = [x, 0, chroma];
  else [rr, gg, bb] = [chroma, 0, x];
  return [Math.round((rr + m) * 255), Math.round((gg + m) * 255), Math.round((bb + m) * 255)];
}

/** Applies the grade to RGBA bytes in place. Alpha is untouched. */
export function gradePixels(data: Uint8ClampedArray, grade: Grade): void {
  const { r: tr, g: tg, b: tb, hsl, lut } = grade;
  const k = grade.lutIntensity;
  const out = [0, 0, 0];
  for (let index = 0; index < data.length; index += 4) {
    let r = tr[data[index]!]!;
    let g = tg[data[index + 1]!]!;
    let b = tb[data[index + 2]!]!;
    if (hsl) [r, g, b] = adjustHsl(hsl, r, g, b);
    if (lut) {
      sampleLut(lut, r / 255, g / 255, b / 255, out);
      r += (out[0]! * 255 - r) * k;
      g += (out[1]! * 255 - g) * k;
      b += (out[2]! * 255 - b) * k;
    }
    data[index] = r;
    data[index + 1] = g;
    data[index + 2] = b;
  }
}
