import { describe, expect, test } from "vitest";
import {
  CLIP_HIGH,
  CLIP_LOW,
  SCOPE_BINS,
  WAVEFORM_COLUMNS,
  WAVEFORM_ROWS,
  computeScopes,
  luma709,
} from "./compute";

function solid(width: number, height: number, r: number, g: number, b: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set([r, g, b, 255], i * 4);
  return data;
}
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe("scope maths", () => {
  test("luma uses Rec. 709 weights that sum to one", () => {
    expect(luma709(255, 255, 255)).toBeCloseTo(255, 9);
    expect(luma709(255, 0, 0)).toBeCloseTo(54.213, 3);
    expect(luma709(0, 255, 0)).toBeCloseTo(182.376, 3);
    expect(luma709(0, 0, 255)).toBeCloseTo(18.411, 3);
  });

  test("every histogram and the waveform account for every sampled pixel", () => {
    const frame = computeScopes(solid(16, 8, 10, 120, 240), 16, 8);
    for (const histogram of Object.values(frame.histogram)) {
      expect(histogram).toHaveLength(SCOPE_BINS);
      expect(sum(histogram)).toBe(128);
    }
    expect(frame.waveform).toHaveLength(WAVEFORM_ROWS);
    expect(frame.waveform.every((row) => row.length === WAVEFORM_COLUMNS)).toBe(true);
    expect(sum(frame.waveform.flat())).toBe(128);
  });

  test("pure black and pure white sit in the end bins, rows and clip counts", () => {
    const black = computeScopes(solid(4, 4, 0, 0, 0), 4, 4);
    expect(black.histogram.luma[0]).toBe(16);
    expect(black.waveform[WAVEFORM_ROWS - 1]!.reduce((a, b) => a + b)).toBe(16);
    expect(black.stats).toMatchObject({ lumaMin: 0, lumaMax: 0, crushedPercent: 100, clippedPercent: 0 });
    const white = computeScopes(solid(4, 4, 255, 255, 255), 4, 4);
    expect(white.histogram.luma[SCOPE_BINS - 1]).toBe(16);
    expect(white.waveform[0]!.reduce((a, b) => a + b)).toBe(16);
    expect(white.stats).toMatchObject({ lumaMax: 255, clippedPercent: 100, crushedPercent: 0 });
  });

  test("the crush and clip thresholds are inclusive at the documented levels", () => {
    expect(CLIP_LOW).toBe(2);
    expect(CLIP_HIGH).toBe(253);
    expect(computeScopes(solid(2, 2, 2, 2, 2), 2, 2).stats.crushedPercent).toBe(100);
    expect(computeScopes(solid(2, 2, 3, 3, 3), 2, 2).stats.crushedPercent).toBe(0);
    expect(computeScopes(solid(2, 2, 253, 253, 253), 2, 2).stats.clippedPercent).toBe(100);
    expect(computeScopes(solid(2, 2, 252, 252, 252), 2, 2).stats.clippedPercent).toBe(0);
  });

  test("a buffer shorter than width x height only counts the pixels it holds", () => {
    const data = solid(4, 1, 100, 100, 100); // 4 pixels, but the frame claims 10 x 10
    expect(computeScopes(data, 10, 10).stats.pixels).toBe(4);
  });

  test("zero size input gives zeroed stats and no NaN", () => {
    const frame = computeScopes(new Uint8ClampedArray(0), 0, 0);
    expect(frame.stats).toMatchObject({ pixels: 0, lumaMin: 0, lumaMax: 0, lumaMean: 0, crushedPercent: 0 });
    expect(frame.stats.mean).toEqual({ r: 0, g: 0, b: 0 });
  });

  test("maxPixels samples every nth pixel but keeps the mean right", () => {
    const frame = computeScopes(solid(100, 100, 50, 100, 150), 100, 100, 1000);
    expect(frame.stats.pixels).toBeLessThanOrEqual(1000);
    expect(frame.stats.pixels).toBeGreaterThan(400);
    expect(frame.stats.mean).toEqual({ r: 50, g: 100, b: 150 });
  });

  test("works on a plain array as well as a typed array", () => {
    const frame = computeScopes([255, 0, 0, 255, 0, 255, 0, 255], 2, 1);
    expect(frame.stats.pixels).toBe(2);
    expect(frame.histogram.r[SCOPE_BINS - 1]).toBe(1);
    expect(frame.histogram.g[SCOPE_BINS - 1]).toBe(1);
  });
});
