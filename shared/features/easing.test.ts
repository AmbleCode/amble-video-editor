import { describe, expect, test } from "vitest";
import { EASING_NAMES, cubicBezier, ease, easingFunction, easingLabel } from "./easing";

describe("easing functions", () => {
  test("there are about thirty named curves plus the specials", () => {
    expect(EASING_NAMES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(EASING_NAMES).size).toBe(EASING_NAMES.length);
    for (const family of [
      "quad",
      "cubic",
      "quart",
      "quint",
      "sine",
      "expo",
      "circ",
      "back",
      "elastic",
      "bounce",
    ]) {
      for (const suffix of ["in", "out", "in-out"])
        expect(EASING_NAMES).toContain(`${family}-${suffix}`);
    }
  });

  test("every easing starts at 0, ends at 1 and stays finite", () => {
    for (const name of EASING_NAMES) {
      const fn = easingFunction(name);
      expect(fn(0), name).toBe(0);
      expect(fn(1), name).toBe(1);
      for (let step = 1; step < 100; step += 1) {
        expect(Number.isFinite(fn(step / 100)), `${name} @${step}`).toBe(true);
      }
      // Input outside 0..1 is clamped.
      expect(fn(-5)).toBe(0);
      expect(fn(7)).toBe(1);
    }
  });

  test("monotonic families never go backwards", () => {
    const monotonic = EASING_NAMES.filter(
      (name) => !/^(back|elastic|bounce)/.test(name) && name !== "bezier" && name !== "steps",
    );
    for (const name of monotonic) {
      const fn = easingFunction(name);
      let previous = 0;
      for (let step = 1; step <= 200; step += 1) {
        const value = fn(step / 200);
        expect(value, `${name} @${step}`).toBeGreaterThanOrEqual(previous - 1e-9);
        previous = value;
      }
    }
  });

  test("known values", () => {
    expect(ease("linear", 0.25)).toBeCloseTo(0.25, 12);
    expect(ease("quad-in", 0.5)).toBeCloseTo(0.25, 12);
    expect(ease("quad-out", 0.5)).toBeCloseTo(0.75, 12);
    expect(ease("cubic-in", 0.5)).toBeCloseTo(0.125, 12);
    expect(ease("quart-in", 0.5)).toBeCloseTo(0.0625, 12);
    expect(ease("quint-in", 0.5)).toBeCloseTo(0.03125, 12);
    expect(ease("sine-in", 0.5)).toBeCloseTo(1 - Math.cos(Math.PI / 4), 12);
    expect(ease("expo-in", 0.5)).toBeCloseTo(2 ** -5, 12);
    expect(ease("circ-in", 0.5)).toBeCloseTo(1 - Math.sqrt(0.75), 12);
    for (const family of [
      "quad",
      "cubic",
      "quart",
      "quint",
      "sine",
      "expo",
      "circ",
      "back",
      "elastic",
      "bounce",
    ]) {
      expect(ease(`${family}-in-out`, 0.5), family).toBeCloseTo(0.5, 9);
    }
  });

  test("in and out are mirror images", () => {
    for (const family of ["quad", "back", "elastic", "bounce", "expo"]) {
      for (const t of [0.1, 0.3, 0.6, 0.9]) {
        expect(ease(`${family}-out`, t)).toBeCloseTo(1 - ease(`${family}-in`, 1 - t), 12);
      }
    }
  });

  test("back overshoots and bounce lands on the target", () => {
    expect(ease("back-in", 0.2)).toBeLessThan(0);
    expect(ease("back-out", 0.8)).toBeGreaterThan(1);
    expect(ease("elastic-out", 0.15)).toBeGreaterThan(1);
    expect(ease("bounce-out", 0.9)).toBeGreaterThan(0.9);
    expect(ease("bounce-out", 0.9)).toBeLessThanOrEqual(1);
  });

  test("hold jumps only at the end and steps are quantised", () => {
    expect(ease("hold", 0.99)).toBe(0);
    expect(ease("hold", 1)).toBe(1);
    expect(ease("steps", 0.24, { steps: 4 })).toBe(0);
    expect(ease("steps", 0.26, { steps: 4 })).toBe(0.25);
    expect(ease("steps", 0.76, { steps: 4 })).toBe(0.75);
    expect(ease("steps", 0.5, { steps: 2 })).toBe(0.5);
    expect(ease("steps", 0.5)).toBe(0.5); // default 4 steps
  });

  test("unknown names fall back to linear", () => {
    expect(easingFunction("nonsense")(0.4)).toBeCloseTo(0.4, 12);
  });

  test("labels read well", () => {
    expect(easingLabel("quad-in-out")).toBe("Quad in out");
    expect(easingLabel("bezier")).toBe("Custom bezier");
  });
});

describe("cubic bezier", () => {
  test("a diagonal line is linear", () => {
    const line = cubicBezier(1 / 3, 1 / 3, 2 / 3, 2 / 3);
    for (const t of [0.1, 0.37, 0.5, 0.82]) expect(line(t)).toBeCloseTo(t, 6);
  });

  test("matches the CSS keyword curves at known points", () => {
    // Reference values of cubic-bezier(0.25, 0.1, 0.25, 1) ("ease") from the CSS spec's
    // formula, computed independently by brute-force parametric sampling below.
    const reference = (x1: number, y1: number, x2: number, y2: number, t: number) => {
      let best = 0;
      let bestError = Infinity;
      for (let index = 0; index <= 200_000; index += 1) {
        const s = index / 200_000;
        const mt = 1 - s;
        const x = 3 * mt * mt * s * x1 + 3 * mt * s * s * x2 + s * s * s;
        const error = Math.abs(x - t);
        if (error < bestError) {
          bestError = error;
          best = 3 * mt * mt * s * y1 + 3 * mt * s * s * y2 + s * s * s;
        }
      }
      return best;
    };
    const cases: [number, number, number, number][] = [
      [0.25, 0.1, 0.25, 1],
      [0.42, 0, 1, 1],
      [0, 0, 0.58, 1],
      [0.42, 0, 0.58, 1],
      [0.68, -0.55, 0.27, 1.55],
      [0.1, 0.9, 0.9, 0.1],
    ];
    for (const [x1, y1, x2, y2] of cases) {
      const fn = cubicBezier(x1, y1, x2, y2);
      for (const t of [0.05, 0.2, 0.4, 0.5, 0.7, 0.95]) {
        expect(fn(t), `${[x1, y1, x2, y2]} @${t}`).toBeCloseTo(reference(x1, y1, x2, y2, t), 4);
      }
    }
  });

  test("ease keywords use the CSS control points", () => {
    expect(ease("ease-in", 0.5)).toBeCloseTo(cubicBezier(0.42, 0, 1, 1)(0.5), 12);
    expect(ease("ease-in-out", 0.5)).toBeCloseTo(0.5, 6);
    expect(ease("bezier", 0.5, { bezier: [0.25, 0.1, 0.25, 1] })).toBeCloseTo(0.8024, 3);
  });

  test("steep curves still converge", () => {
    const fn = cubicBezier(0.99, 0, 0.01, 1);
    expect(fn(0.5)).toBeCloseTo(0.5, 5);
    const flat = cubicBezier(0, 1, 1, 0);
    expect(Number.isFinite(flat(0.5))).toBe(true);
  });
});
