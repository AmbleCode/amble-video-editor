// Video scopes from one frame of pixels. Pure: RGBA bytes in, numbers out, so it is tested
// without a browser. Luma uses Rec. 709 weights on the display (gamma-encoded) values, which is
// what a colourist's scope shows; it is a monitor of the preview canvas, not of the source file.

export const SCOPE_BINS = 64;
export const WAVEFORM_COLUMNS = 32;
export const WAVEFORM_ROWS = 16;
/** Pixels at or under / over these 8-bit levels count as crushed or clipped. */
export const CLIP_LOW = 2;
export const CLIP_HIGH = 253;

export interface ScopeFrame {
  /** Counts per bin, 0..255 mapped to SCOPE_BINS bins. */
  histogram: { luma: number[]; r: number[]; g: number[]; b: number[] };
  /** [row][column] pixel counts, row 0 = brightest. */
  waveform: number[][];
  stats: {
    pixels: number;
    lumaMin: number;
    lumaMax: number;
    lumaMean: number;
    /** Percent of pixels crushed to black / clipped to white (luma). */
    crushedPercent: number;
    clippedPercent: number;
    mean: { r: number; g: number; b: number };
  };
}

export const luma709 = (r: number, g: number, b: number): number =>
  0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Analyse RGBA pixels, sampling at most `maxPixels` of them (every nth) to stay cheap. */
export function computeScopes(
  data: ArrayLike<number>,
  width: number,
  height: number,
  maxPixels = 120_000,
): ScopeFrame {
  const total = Math.min(width * height, Math.floor(data.length / 4));
  const stride = Math.max(1, Math.ceil(total / maxPixels));
  const bins = () => new Array<number>(SCOPE_BINS).fill(0);
  const histogram = { luma: bins(), r: bins(), g: bins(), b: bins() };
  const waveform = Array.from({ length: WAVEFORM_ROWS }, () =>
    new Array<number>(WAVEFORM_COLUMNS).fill(0),
  );
  let count = 0;
  let sumLuma = 0;
  let minLuma = 255;
  let maxLuma = 0;
  let crushed = 0;
  let clipped = 0;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  const bin = (value: number) => Math.min(SCOPE_BINS - 1, Math.floor((value / 256) * SCOPE_BINS));
  for (let pixel = 0; pixel < total; pixel += stride) {
    const at = pixel * 4;
    const r = data[at]!;
    const g = data[at + 1]!;
    const b = data[at + 2]!;
    const y = luma709(r, g, b);
    histogram.r[bin(r)]! += 1;
    histogram.g[bin(g)]! += 1;
    histogram.b[bin(b)]! += 1;
    histogram.luma[bin(y)]! += 1;
    const column = Math.min(
      WAVEFORM_COLUMNS - 1,
      Math.floor(((pixel % width) / width) * WAVEFORM_COLUMNS),
    );
    const row =
      WAVEFORM_ROWS - 1 - Math.min(WAVEFORM_ROWS - 1, Math.floor((y / 256) * WAVEFORM_ROWS));
    waveform[row]![column]! += 1;
    sumLuma += y;
    minLuma = Math.min(minLuma, y);
    maxLuma = Math.max(maxLuma, y);
    if (y <= CLIP_LOW) crushed += 1;
    if (y >= CLIP_HIGH) clipped += 1;
    sr += r;
    sg += g;
    sb += b;
    count += 1;
  }
  const percent = (value: number) => (count === 0 ? 0 : Math.round((value / count) * 1000) / 10);
  const mean = (value: number) => (count === 0 ? 0 : Math.round((value / count) * 10) / 10);
  return {
    histogram,
    waveform,
    stats: {
      pixels: count,
      lumaMin: count === 0 ? 0 : Math.round(minLuma),
      lumaMax: Math.round(maxLuma),
      lumaMean: mean(sumLuma),
      crushedPercent: percent(crushed),
      clippedPercent: percent(clipped),
      mean: { r: mean(sr), g: mean(sg), b: mean(sb) },
    },
  };
}
