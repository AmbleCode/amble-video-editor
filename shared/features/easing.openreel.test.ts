// Ported from Augani/openreel-video packages/core/src/animation/easing-functions.test.ts and
// packages/core/src/animation/evaluate-keyframes.test.ts @367d7e90 (MIT, Copyright (c) 2024-2026
// Augustus Otu and Contributors; see LICENSE-openreel), adapted to shared/features/easing.ts and
// shared/features/keyframes.ts. Amble names curves in kebab case ("quad-in") and keeps the
// CSS keywords as bezier curves, so the camelCase catalogue and the alias test are re-expressed.
import { describe, expect, test } from "vitest";
import { EASING_NAMES, easingFunction } from "./easing";
import { evaluateKeyframes, type Keyframe } from "./keyframes";

const frame = (t: number, value: number, easing: Keyframe["easing"] = "linear"): Keyframe => ({
  t,
  value,
  easing,
});

describe("easing catalogue (OpenReel easing-functions)", () => {
  test("exposes a catalogue of unique names", () => {
    expect(EASING_NAMES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(EASING_NAMES).size).toBe(EASING_NAMES.length);
  });

  test("keeps named easings anchored at the endpoints", () => {
    for (const name of EASING_NAMES) {
      expect(easingFunction(name)(0), name).toBeCloseTo(0, 6);
      expect(easingFunction(name)(1), name).toBeCloseTo(1, 6);
    }
  });

  test("the CSS keyword easings start slow, end slow or both", () => {
    // Upstream aliased ease-in to easeInQuad; Amble uses the CSS cubic-bezier definitions.
    expect(easingFunction("ease-in")(0.5)).toBeLessThan(0.5);
    expect(easingFunction("ease-out")(0.5)).toBeGreaterThan(0.5);
    expect(easingFunction("ease-in-out")(0.5)).toBeCloseTo(0.5, 6);
  });

  test("hold keyframes are stepped interpolation", () => {
    const hold = easingFunction("hold");
    expect(hold(0)).toBe(0);
    expect(hold(0.999)).toBe(0);
    expect(hold(1)).toBe(1);
  });
});

describe("evaluateKeyframes (OpenReel evaluate-keyframes)", () => {
  test("interpolates numeric tracks at a fixed time", () => {
    expect(evaluateKeyframes([frame(0, 0), frame(1, 1)], 0.5)).toBeCloseTo(0.5, 6);
    expect(evaluateKeyframes([frame(0, 0), frame(1, 90)], 0.5)).toBeCloseTo(45, 6);
  });

  test("honours the named easing of the segment start", () => {
    const frames = [frame(0, 0, "back-out"), frame(1, 100)];
    expect(evaluateKeyframes(frames, 0.5)).toBeCloseTo(easingFunction("back-out")(0.5) * 100, 6);
    expect(evaluateKeyframes(frames, 0.5)).not.toBeCloseTo(50, 6);
  });

  test("hold keyframes keep the value until the next keyframe", () => {
    const frames = [frame(0, 2, "hold"), frame(1, 12)];
    expect(evaluateKeyframes(frames, 0.5)).toBe(2);
    expect(evaluateKeyframes(frames, 0.999)).toBe(2);
    expect(evaluateKeyframes(frames, 1)).toBe(12);
  });

  test("clamps to the first and last values outside the track", () => {
    const frames = [frame(1, 5), frame(2, 9)];
    expect(evaluateKeyframes(frames, 0)).toBe(5);
    expect(evaluateKeyframes(frames, 10)).toBe(9);
    expect(evaluateKeyframes([], 1)).toBe(0);
  });
});
