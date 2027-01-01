import { describe, expect, test } from "vitest";
import {
  clamp,
  envelopeBars,
  formatValue,
  parseTyped,
  ratioFromValue,
  valueFromRatio,
} from "./slider-math";

describe("slider maths", () => {
  test("clamp", () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-5, 0, 3)).toBe(0);
    expect(clamp(2, 0, 3)).toBe(2);
  });

  test("valueFromRatio snaps to the step and stays inside the range", () => {
    expect(valueFromRatio(0, -12, 12, 0.5)).toBe(-12);
    expect(valueFromRatio(1, -12, 12, 0.5)).toBe(12);
    expect(valueFromRatio(0.5, -12, 12, 0.5)).toBe(0);
    expect(valueFromRatio(0.3333, 0, 1, 0.1)).toBe(0.3);
    expect(valueFromRatio(-4, 0, 10, 1)).toBe(0);
    expect(valueFromRatio(9, 0, 10, 1)).toBe(10);
    expect(valueFromRatio(0.123456, 0, 1, 0)).toBe(0.123);
    expect(valueFromRatio(0.37, 0, 10, 1)).toBe(4);
  });

  test("ratioFromValue inverts it and handles a flat range", () => {
    expect(ratioFromValue(0, -12, 12)).toBe(0.5);
    expect(ratioFromValue(99, -12, 12)).toBe(1);
    expect(ratioFromValue(-99, -12, 12)).toBe(0);
    expect(ratioFromValue(5, 5, 5)).toBe(0);
  });

  test("parseTyped reads numbers with units and clamps", () => {
    expect(parseTyped("-6", -12, 12)).toBe(-6);
    expect(parseTyped(" 6 dB ", -12, 12, "dB")).toBe(6);
    expect(parseTyped("3db", -12, 12)).toBe(3);
    expect(parseTyped("0.5s", 0, 5)).toBe(0.5);
    expect(parseTyped("50%", 0, 100)).toBe(50);
    expect(parseTyped("+2.5", -12, 12)).toBe(2.5);
    expect(parseTyped(".5", 0, 1)).toBe(0.5);
    expect(parseTyped("99", -12, 12)).toBe(12);
    for (const bad of ["", "  ", "abc", "1.2.3", "--1", "NaN", "Infinity", "1e3"])
      expect(parseTyped(bad, 0, 10), bad).toBeNull();
  });

  test("envelopeBars shows the fade shape over the clip", () => {
    const bars = envelopeBars({ duration: 10, fadeIn: 2, fadeOut: 2, count: 10 });
    expect(bars).toHaveLength(10);
    expect(bars[0]!).toBeLessThan(bars[2]!);
    expect(bars[9]!).toBeLessThan(bars[7]!);
    expect(bars[4]).toBeCloseTo(1, 6);
    for (const bar of bars) {
      expect(bar).toBeGreaterThanOrEqual(0);
      expect(bar).toBeLessThanOrEqual(1);
    }
    expect(envelopeBars({ duration: 10, fadeIn: 0, fadeOut: 0, count: 4 })).toEqual([1, 1, 1, 1]);
    expect(envelopeBars({ duration: 0, fadeIn: 1, fadeOut: 1, count: 4 })).toEqual([]);
    expect(envelopeBars({ duration: 5, fadeIn: 1, fadeOut: 1, count: 0 })).toEqual([]);
  });

  test("formatValue", () => {
    expect(formatValue(-6, "dB")).toBe("-6.0 dB");
    expect(formatValue(3, "dB")).toBe("+3.0 dB");
    expect(formatValue(0, "dB")).toBe("0.0 dB");
    expect(formatValue(0.25, "s", 2)).toBe("0.25 s");
    expect(formatValue(250, "ms")).toBe("250 ms");
    expect(formatValue(7.26, "")).toBe("7.3");
  });
});
