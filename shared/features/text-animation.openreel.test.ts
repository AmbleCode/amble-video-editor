// Ported from Augani/openreel-video packages/core/src/text/text-animation-presets.test.ts
// @367d7e90 (MIT, Copyright (c) 2024-2026 Augustus Otu and Contributors; see LICENSE-openreel),
// adapted to shared/features/text-animation.ts. Upstream animates per text unit with a new
// entrance pack (rise, swing, zoom-blur, cascade); Amble animates the whole block and has its
// own catalogue, so the shared entrances (drop, elastic) and the "settles into a stable final
// state" and "staggered reveal" contracts are ported against the matching Amble presets.
import { describe, expect, test } from "vitest";
import {
  NEUTRAL_TEXT_FRAME,
  TEXT_ANIMATION_PRESETS,
  textAnimationFrame,
  textAnimationInfo,
} from "./text-animation";

const info = textAnimationInfo("Open Reel video");
const ENTRANCES = ["drop", "elastic", "bounce", "zoom-in", "spin-in"] as const;

describe("entrance presets (OpenReel text-animation-presets)", () => {
  test("publishes a unique catalogue containing the entrances", () => {
    expect(new Set(TEXT_ANIMATION_PRESETS).size).toBe(TEXT_ANIMATION_PRESETS.length);
    for (const preset of ENTRANCES) expect(TEXT_ANIMATION_PRESETS).toContain(preset);
  });

  test.each(ENTRANCES)("%s starts hidden-ish and settles into the stable final state", (preset) => {
    const start = textAnimationFrame(preset, 0, info);
    const end = textAnimationFrame(preset, 1, info);
    expect(start.alpha).toBeLessThanOrEqual(0.5);
    expect(end.alpha).toBeCloseTo(1);
    expect(end.dx).toBeCloseTo(0);
    expect(end.dy).toBeCloseTo(0);
    expect(end.rotate).toBeCloseTo(0);
    expect(end.blur).toBeCloseTo(0);
    expect(end.scaleX).toBeCloseTo(1);
    expect(end.scaleY).toBeCloseTo(1);
    expect(end).toEqual(NEUTRAL_TEXT_FRAME);
  });

  test("elastic overshoots its final scale before settling", () => {
    const peak = Math.max(
      ...Array.from({ length: 100 }, (_, step) => textAnimationFrame("elastic", step / 100, info).scaleX),
    );
    expect(peak).toBeGreaterThan(1);
  });

  test("a staggered reveal shows later words after earlier ones", () => {
    const early = textAnimationFrame("word-by-word", 0.34, info).visibleChars!;
    const late = textAnimationFrame("word-by-word", 0.67, info).visibleChars!;
    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(early);
    expect(textAnimationFrame("word-by-word", 0.001, info).visibleChars).toBeLessThanOrEqual(info.wordEnds[0]!);
  });
});
