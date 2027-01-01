// Ported from Augani/openreel-video packages/core/src/audio/clip-fade-envelope.test.ts and
// packages/core/src/audio/clip-volume-automation.test.ts @367d7e90 (MIT, Copyright (c)
// 2024-2026 Augustus Otu and Contributors; see LICENSE-openreel), adapted to
// client/audio/curve.ts (fadeCurve + sliceCurve) and shared/features/keyframes.ts. Upstream
// returns points relative to the requested range; Amble keeps timeline seconds, so the
// expected times are shifted by the range start.
import { describe, expect, test } from "vitest";
import { evaluateKeyframes, type Keyframe } from "../../shared/features/keyframes";
import { curveValueAt, fadeCurve, sliceCurve } from "./curve";

describe("clip fade envelope over a render range (OpenReel clip-fade-envelope)", () => {
  test("a middle chunk of a faded clip sits at full level", () => {
    const curve = fadeCurve({ start: 0, duration: 10, fadeIn: 2, fadeOut: 2 })!;
    const range = sliceCurve(curve, 4);
    // Upstream expects 1 at the start and 1 at +2 s.
    expect(curveValueAt(range, 4)).toBe(1);
    expect(curveValueAt(range, 6)).toBe(1);
  });

  test("playback starting inside the fade-in begins at the partial level", () => {
    const curve = fadeCurve({ start: 0, duration: 10, fadeIn: 2, fadeOut: 0 })!;
    const range = sliceCurve(curve, 1);
    expect(range[0]).toEqual({ time: 1, value: 0.5 });
    expect(range[1]).toEqual({ time: 2, value: 1 });
  });

  test("a clip-end fade is scheduled relative to the range", () => {
    const curve = fadeCurve({ start: 0, duration: 10, fadeIn: 0, fadeOut: 2 })!;
    const range = sliceCurve(curve, 7);
    expect(range[0]).toEqual({ time: 7, value: 1 });
    expect(curveValueAt(range, 8)).toBe(1);
    expect(curveValueAt(range, 9)).toBeCloseTo(0.5, 9);
    expect(curveValueAt(range, 10)).toBe(0);
  });
});

describe("volume automation over a range (OpenReel clip-volume-automation)", () => {
  const frames = (...points: Array<[number, number]>): Keyframe[] =>
    points.map(([t, value]) => ({ t, value, easing: "linear" }));

  test("interpolates the start and end of a trimmed range", () => {
    const track = frames([0.5, 0.4], [1, 1]);
    // Range 0.75..0.95 of the automation.
    expect(evaluateKeyframes(track, 0.75)).toBeCloseTo(0.7, 9);
    expect(evaluateKeyframes(track, 0.95)).toBeCloseTo(0.94, 9);
  });

  test("holds the first value before the first keyframe and interpolates the range end", () => {
    const track = frames([0.4, 0.5], [0.9, 1]);
    expect(evaluateKeyframes(track, 0)).toBe(0.5);
    expect(evaluateKeyframes(track, 0.4)).toBe(0.5);
    expect(evaluateKeyframes(track, 0.6)).toBeCloseTo(0.7, 9);
  });
});
