// Ported from Augani/openreel-video packages/core/src/video/canvas-fit.test.ts @367d7e90 (MIT,
// Copyright (c) 2024-2026 Augustus Otu and Contributors; see LICENSE-openreel), adapted to
// layoutMedia in client/render/clip-geometry.ts. Upstream returns the enlarged size of the
// source for "cover"; Amble keeps the draw rect at the canvas and crops the source instead, so
// the cover cases assert the cropped source rect (same picture, different representation).
import { describe, expect, test } from "vitest";
import { layoutMedia, snapBox } from "./clip-geometry";

const NO_CROP = { l: 0, t: 0, r: 0, b: 0 };
const portrait = { canvasWidth: 1080, canvasHeight: 1920, crop: NO_CROP };

describe("layoutMedia fit modes (OpenReel canvas-fit)", () => {
  test("contain fits a landscape source inside a portrait canvas", () => {
    const { base } = layoutMedia({ ...portrait, sourceWidth: 1920, sourceHeight: 1080, fit: "contain" });
    expect(base.w).toBe(1080);
    expect(base.h).toBe(607.5);
    expect(base.x).toBe(0);
    expect(base.y).toBeCloseTo((1920 - 607.5) / 2, 6);
  });

  test("cover fills the canvas without distorting the source", () => {
    const { src, base } = layoutMedia({ ...portrait, sourceWidth: 1920, sourceHeight: 1080, fit: "cover" });
    expect(base).toEqual({ x: 0, y: 0, w: 1080, h: 1920 });
    // Upstream: scaled width 3413.333 at height 1920 (the canvas ratio is 0.5625).
    expect(src.h).toBe(1080);
    expect(src.w).toBeCloseTo(1080 * (1080 / 1920), 6);
    expect(src.x).toBeCloseTo((1920 - src.w) / 2, 6);
  });

  test("stretch fills the canvas with the whole source", () => {
    const { src, base } = layoutMedia({ ...portrait, sourceWidth: 1920, sourceHeight: 1080, fit: "stretch" });
    expect(base).toEqual({ x: 0, y: 0, w: 1080, h: 1920 });
    expect(src).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
  });

  test("cover uses the cropped source aspect ratio", () => {
    const { src } = layoutMedia({
      ...portrait,
      sourceWidth: 1920,
      sourceHeight: 1080,
      crop: { l: 0.25, t: 0, r: 0.25, b: 0 },
      fit: "cover",
    });
    // Cropped source is 960x1080; a 9:16 window of it is 607.5 wide.
    expect(src.h).toBe(1080);
    expect(src.w).toBeCloseTo(607.5, 6);
  });

  test("a source with unknown size falls back to the canvas", () => {
    const { base } = layoutMedia({ ...portrait, sourceWidth: 0, sourceHeight: 0, fit: "cover" });
    expect(base).toEqual({ x: 0, y: 0, w: 1080, h: 1920 });
  });
});

// Ported from apps/web/src/components/editor/preview/canvas-snapping.test.ts @367d7e90 (MIT,
// Copyright (c) 2024-2026 Augustus Otu and Contributors). Upstream snaps normalised positions
// to candidate guides; Amble's snapBox works on a box in canvas pixels against the canvas
// centre and edges, so the same two behaviours are asserted there.
describe("snapBox (OpenReel canvas-snapping)", () => {
  test("snaps each axis independently to the nearest centre or edge guide", () => {
    // Box centred 6 px left of the canvas centre, bottom edge 5 px short of the canvas edge.
    const fix = snapBox({ x: 484, y: 1815, w: 100, h: 100 }, 1080, 1920, 8);
    expect(fix.dx).toBe(6);
    expect(fix.vertical).toBe(540);
    expect(fix.dy).toBe(5);
    expect(fix.horizontal).toBe(1920);
  });

  test("leaves a box alone outside the threshold", () => {
    expect(snapBox({ x: 300, y: 700, w: 100, h: 100 }, 1080, 1920, 8)).toEqual({
      dx: 0,
      dy: 0,
      vertical: null,
      horizontal: null,
    });
  });
});
