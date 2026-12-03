import { describe, expect, test } from "vitest";
import { computeScopes, SCOPE_BINS } from "./compute";

function frame(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number],
) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      data.set([r, g, b, 255], (y * width + x) * 4);
    }
  return data;
}

describe("computeScopes", () => {
  test("a mid grey frame sits in one bin with no clipping", () => {
    const scopes = computeScopes(
      frame(16, 16, () => [128, 128, 128]),
      16,
      16,
    );
    expect(scopes.histogram.luma[SCOPE_BINS / 2]).toBe(256);
    expect(scopes.stats).toMatchObject({
      pixels: 256,
      lumaMin: 128,
      lumaMax: 128,
      crushedPercent: 0,
      clippedPercent: 0,
    });
  });

  test("reports crushed blacks and clipped whites", () => {
    const scopes = computeScopes(
      frame(10, 10, (x) => (x < 3 ? [0, 0, 0] : x > 7 ? [255, 255, 255] : [100, 100, 100])),
      10,
      10,
    );
    expect(scopes.stats.crushedPercent).toBe(30);
    expect(scopes.stats.clippedPercent).toBe(20);
    expect(scopes.stats.lumaMin).toBe(0);
    expect(scopes.stats.lumaMax).toBe(255);
  });

  test("channel means and per-channel histograms separate colours", () => {
    const scopes = computeScopes(
      frame(8, 8, () => [255, 0, 0]),
      8,
      8,
    );
    expect(scopes.stats.mean).toEqual({ r: 255, g: 0, b: 0 });
    expect(scopes.histogram.r[SCOPE_BINS - 1]).toBe(64);
    expect(scopes.histogram.g[0]).toBe(64);
  });

  test("the waveform places bright columns high and dark columns low", () => {
    const scopes = computeScopes(
      frame(32, 8, (x) => (x < 16 ? [250, 250, 250] : [5, 5, 5])),
      32,
      8,
    );
    expect(scopes.waveform[0]![0]).toBeGreaterThan(0);
    expect(scopes.waveform[15]![31]).toBeGreaterThan(0);
    expect(scopes.waveform[15]![0]).toBe(0);
  });

  test("samples large frames and handles an empty one", () => {
    expect(
      computeScopes(
        frame(1000, 500, () => [10, 20, 30]),
        1000,
        500,
      ).stats.pixels,
    ).toBeLessThanOrEqual(125_000);
    expect(computeScopes(new Uint8ClampedArray(0), 0, 0).stats.pixels).toBe(0);
  });
});
