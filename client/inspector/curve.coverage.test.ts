import { describe, expect, test } from "vitest";
import type { Keyframe } from "../../shared/features/keyframes";
import {
  curveBox,
  hitKeyframe,
  sampleCurve,
  timeToX,
  valueToY,
  valueWindow,
  xToTime,
  yToValue,
} from "./curve";

const frame = (t: number, value: number): Keyframe => ({ t, value, easing: "linear" }) as Keyframe;

describe("curve editor maths", () => {
  const box = curveBox(220, 120);

  test("curveBox pads and never collapses", () => {
    expect(box).toEqual({ left: 10, top: 10, width: 200, height: 100 });
    expect(curveBox(5, 5)).toMatchObject({ width: 1, height: 1 });
  });

  test("time and x convert both ways and clamp", () => {
    expect(timeToX(box, 4, 0)).toBe(10);
    expect(timeToX(box, 4, 4)).toBe(210);
    expect(timeToX(box, 0, 3)).toBe(10); // zero duration
    expect(xToTime(box, 4, 110)).toBe(2);
    expect(xToTime(box, 4, -500)).toBe(0);
    expect(xToTime(box, 4, 9999)).toBe(4);
  });

  test("value and y convert both ways", () => {
    const window = { min: 0, max: 10 };
    expect(valueToY(box, window, 0)).toBe(110);
    expect(valueToY(box, window, 10)).toBe(10);
    expect(yToValue(box, window, 60)).toBe(5);
    for (const value of [0, 2.5, 7, 10]) expect(yToValue(box, window, valueToY(box, window, value))).toBeCloseTo(value, 9);
    // A flat window does not divide by zero.
    expect(Number.isFinite(valueToY(box, { min: 3, max: 3 }, 3))).toBe(true);
  });

  test("valueWindow adds a margin and widens a flat series to a sliver of the range", () => {
    const wide = valueWindow([frame(0, 0), frame(1, 10)], { range: [0, 100] }, [0, 10]);
    expect(wide.min).toBeCloseTo(-1.5, 9);
    expect(wide.max).toBeCloseTo(11.5, 9);
    const flat = valueWindow([frame(0, 50), frame(1, 50)], { range: [0, 100] }, [50]);
    expect(flat.max - flat.min).toBeGreaterThan(5);
    expect((flat.max + flat.min) / 2).toBeCloseTo(50, 9);
  });

  test("hitKeyframe picks the nearest point inside the radius", () => {
    const frames = [frame(0, 0), frame(2, 5), frame(4, 10)];
    const window = { min: 0, max: 10 };
    const at = (t: number, v: number) => [timeToX(box, 4, t), valueToY(box, window, v)] as const;
    expect(hitKeyframe(frames, box, window, 4, ...at(2, 5))).toBe(1);
    expect(hitKeyframe(frames, box, window, 4, at(2, 5)[0] + 5, at(2, 5)[1])).toBe(1);
    expect(hitKeyframe(frames, box, window, 4, at(2, 5)[0] + 30, at(2, 5)[1])).toBe(-1);
    expect(hitKeyframe([], box, window, 4, 0, 0)).toBe(-1);
  });

  test("sampleCurve returns count + 1 values from first to last keyframe", () => {
    const samples = sampleCurve([frame(0, 0), frame(2, 10)], 2, 4);
    expect(samples).toHaveLength(5);
    expect(samples[0]).toBe(0);
    expect(samples[2]).toBeCloseTo(5, 9);
    expect(samples[4]).toBe(10);
  });
});
