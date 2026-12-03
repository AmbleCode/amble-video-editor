import { describe, expect, test } from "vitest";
import {
  NEUTRAL_TEXT_FRAME,
  TEXT_ANIMATION_PRESETS,
  textAnimationAt,
  textAnimationFrame,
  textAnimationInfo,
  wordEnds,
} from "./text-animation";

const info = textAnimationInfo("Hello brave new world");

describe("text animation presets", () => {
  test("there are about twenty presets plus none, and the original ids are kept", () => {
    expect(TEXT_ANIMATION_PRESETS.length).toBeGreaterThanOrEqual(21);
    expect(TEXT_ANIMATION_PRESETS.slice(0, 8)).toEqual([
      "none",
      "fade",
      "slide-up",
      "slide-down",
      "slide-left",
      "slide-right",
      "pop",
      "typewriter",
    ]);
    expect(new Set(TEXT_ANIMATION_PRESETS).size).toBe(TEXT_ANIMATION_PRESETS.length);
  });

  test("every preset settles to the neutral frame at progress 1 and beyond", () => {
    for (const preset of TEXT_ANIMATION_PRESETS) {
      expect(textAnimationFrame(preset, 1, info)).toEqual(NEUTRAL_TEXT_FRAME);
      expect(textAnimationFrame(preset, 7, info)).toEqual(NEUTRAL_TEXT_FRAME);
    }
  });

  test("every preset other than none changes something at the start", () => {
    for (const preset of TEXT_ANIMATION_PRESETS) {
      if (preset === "none") continue;
      expect(textAnimationFrame(preset, 0, info), preset).not.toEqual(NEUTRAL_TEXT_FRAME);
    }
    expect(textAnimationFrame("none", 0, info)).toEqual(NEUTRAL_TEXT_FRAME);
  });

  test("every preset returns finite, bounded numbers over its whole range", () => {
    for (const preset of TEXT_ANIMATION_PRESETS) {
      for (let step = -2; step <= 102; step += 1) {
        const frame = textAnimationFrame(preset, step / 100, info);
        for (const value of [
          frame.alpha,
          frame.dx,
          frame.dy,
          frame.scaleX,
          frame.scaleY,
          frame.rotate,
          frame.skew,
          frame.blur,
          frame.spacing,
        ]) {
          expect(Number.isFinite(value)).toBe(true);
        }
        expect(frame.alpha).toBeGreaterThanOrEqual(0);
        expect(frame.alpha).toBeLessThanOrEqual(1);
        expect(frame.scaleX).toBeGreaterThanOrEqual(0);
        expect(frame.scaleY).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test("slides move in the named direction and fade in", () => {
    const up = textAnimationFrame("slide-up", 0.2, info);
    expect(up.dy).toBeGreaterThan(0); // starts below
    expect(up.alpha).toBeLessThan(1);
    expect(textAnimationFrame("slide-down", 0.2, info).dy).toBeLessThan(0);
    expect(textAnimationFrame("slide-left", 0.2, info).dx).toBeGreaterThan(0);
    expect(textAnimationFrame("slide-right", 0.2, info).dx).toBeLessThan(0);
    expect(textAnimationFrame("slide-up", 0.8, info).dy).toBeLessThan(up.dy);
  });

  test("typewriter reveals characters in order and word-by-word reveals whole words", () => {
    const text = "Hello brave new world";
    const full = textAnimationInfo(text);
    expect(textAnimationFrame("typewriter", 0, full).visibleChars).toBe(0);
    expect(textAnimationFrame("typewriter", 0.5, full).visibleChars).toBe(
      Math.floor(text.length / 2),
    );
    expect(textAnimationFrame("typewriter", 0.999, full).visibleChars).toBe(text.length - 1);
    expect(wordEnds(text)).toEqual([5, 11, 15, 21]);
    expect(textAnimationFrame("word-by-word", 0, full).visibleChars).toBe(0);
    expect(textAnimationFrame("word-by-word", 0.1, full).visibleChars).toBe(5);
    expect(textAnimationFrame("word-by-word", 0.3, full).visibleChars).toBe(11);
    expect(textAnimationFrame("word-by-word", 0.99, full).visibleChars).toBe(21);
  });

  test("pop and elastic overshoot past one, wipe goes from 0 to 1", () => {
    const peak = (preset: "pop" | "elastic") =>
      Math.max(
        ...Array.from(
          { length: 99 },
          (_, i) => textAnimationFrame(preset, (i + 1) / 100, info).scaleX,
        ),
      );
    expect(peak("pop")).toBeGreaterThan(1);
    expect(peak("elastic")).toBeGreaterThan(1);
    expect(textAnimationFrame("wipe", 0, info).wipe).toBe(0);
    expect(textAnimationFrame("wipe", 0.5, info).wipe).toBeCloseTo(0.5, 5);
  });

  test("blur-in starts blurred, tracking starts spread out, flip starts edge-on", () => {
    expect(textAnimationFrame("blur-in", 0, info).blur).toBeGreaterThan(0);
    expect(textAnimationFrame("tracking", 0, info).spacing).toBeGreaterThan(0);
    expect(textAnimationFrame("flip", 0, info).scaleY).toBeLessThan(0.01);
    expect(textAnimationFrame("spin-in", 0, info).rotate).toBeLessThan(0);
    expect(textAnimationFrame("skew-in", 0, info).skew).toBeGreaterThan(0);
  });
});

describe("textAnimationAt (in and out phases over a clip)", () => {
  const fade = { preset: "fade" as const, duration: 1 };

  test("no setting or none/none is neutral", () => {
    expect(textAnimationAt(undefined, 0, 5, info)).toBe(NEUTRAL_TEXT_FRAME);
    expect(textAnimationAt({ preset: "none", duration: 1 }, 0, 5, info)).toBe(NEUTRAL_TEXT_FRAME);
  });

  test("the in animation runs over its duration then stays settled", () => {
    expect(textAnimationAt(fade, 0, 5, info).alpha).toBe(0);
    expect(textAnimationAt(fade, 0.5, 5, info).alpha).toBeCloseTo(0.5, 5);
    expect(textAnimationAt(fade, 1, 5, info).alpha).toBe(1);
    expect(textAnimationAt(fade, 4.9, 5, info).alpha).toBe(1);
  });

  test("an out preset plays in reverse over the last duration seconds", () => {
    const both = { preset: "fade" as const, duration: 1, out: "fade" as const };
    expect(textAnimationAt(both, 3, 5, info).alpha).toBe(1);
    expect(textAnimationAt(both, 4.5, 5, info).alpha).toBeCloseTo(0.5, 5);
    expect(textAnimationAt(both, 5, 5, info).alpha).toBe(0);
    const outOnly = { preset: "none" as const, duration: 1, out: "typewriter" as const };
    expect(textAnimationAt(outOnly, 0, 5, info).visibleChars).toBeNull();
    expect(textAnimationAt(outOnly, 4.5, 5, info).visibleChars).toBe(Math.floor(info.chars * 0.5));
  });

  test("a short clip gives in and out half each and never divides by zero", () => {
    const both = { preset: "fade" as const, duration: 5, out: "fade" as const };
    expect(textAnimationAt(both, 1, 2, info).alpha).toBe(1);
    expect(textAnimationAt(both, 0.5, 2, info).alpha).toBeCloseTo(0.5, 5);
    expect(Number.isFinite(textAnimationAt(both, 0, 0.0001, info).alpha)).toBe(true);
  });
});
