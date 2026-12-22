// Ported from Augani/openreel-video packages/core/src/video/speed-engine.test.ts @367d7e90
// (MIT, Copyright (c) 2024-2026 Augustus Otu and Contributors; see LICENSE-openreel), adapted to
// shared/features/speed.ts. Upstream keeps per-clip state in a SpeedEngine class; Amble stores
// speed on the clip and uses pure functions, and its clip `duration` is the timeline length
// (upstream's "effective duration"), so the source span is duration * speed.
import { describe, expect, test } from "vitest";
import {
  SPEED_RANGE,
  clampSourceTime,
  clipPlaybackRate,
  clipSourceTime,
  sourceSpan,
} from "./speed";

const clip = (speed: number | undefined, reverse = false, duration = 10) => ({
  inPoint: 0,
  duration,
  speed,
  reverse,
});

describe("speed basics", () => {
  test("a clip without speed plays at 1x", () => {
    expect(clipPlaybackRate({})).toBe(1);
    expect(clipPlaybackRate({ speed: 2 })).toBe(2);
  });

  test("the speed range is clamped by the schema range (0.1x to 10x)", () => {
    expect(SPEED_RANGE).toEqual([0.1, 10]);
    // Upstream clamps to 0.1..20; Amble documents 10 as the cap.
    expect(clipPlaybackRate({ speed: Number.NaN })).toBe(1);
    expect(clipPlaybackRate({ speed: -2 })).toBe(1);
  });
});

describe("source time at playback time", () => {
  test("1x maps timeline time to the same source time", () => {
    for (const time of [0, 5, 10]) expect(clipSourceTime(clip(1), time)).toBe(time);
  });

  test("2x doubles the source time", () => {
    expect(clipSourceTime(clip(2, false, 5), 0)).toBe(0);
    expect(clipSourceTime(clip(2, false, 5), 2.5)).toBe(5);
    expect(clipSourceTime(clip(2, false, 5), 5)).toBe(10);
  });

  test("0.5x halves the source time", () => {
    expect(clipSourceTime(clip(0.5, false, 20), 10)).toBe(5);
    expect(clipSourceTime(clip(0.5, false, 20), 20)).toBe(10);
  });

  test("the source time is clamped inside the asset", () => {
    expect(clampSourceTime(clipSourceTime(clip(2, false, 5), 100), 10)).toBeLessThanOrEqual(10);
    expect(clampSourceTime(-1, 10)).toBe(0);
  });

  test("reverse playback starts at the end of the range", () => {
    expect(clipSourceTime(clip(1, true), 0)).toBe(10);
    expect(clipSourceTime(clip(1, true), 5)).toBe(5);
    expect(clipSourceTime(clip(1, true), 10)).toBe(0);
  });

  test("reverse playback at 2x", () => {
    const reversed = clip(2, true, 5);
    expect(clipSourceTime(reversed, 0)).toBe(10);
    expect(clipSourceTime(reversed, 2.5)).toBe(5);
    expect(clipSourceTime(reversed, 5)).toBe(0);
  });

  test("clip-local time is independent of speed and source time advances at the rate", () => {
    const sped = clip(2, false, 5);
    expect(clipSourceTime(sped, 1)).toBe(2);
    expect(sourceSpan(sped)).toBe(10);
  });
});

describe("timeline duration versus source span", () => {
  test.each([
    [1, 10, 10],
    [2, 5, 10],
    [0.5, 20, 10],
  ])("speed %s over %s timeline seconds consumes %s source seconds", (speed, duration, span) => {
    expect(sourceSpan({ duration, speed })).toBe(span);
  });

  test("source time stays proportional across speeds", () => {
    for (const speed of [0.5, 1, 1.5, 2, 3]) {
      const duration = 60 / speed;
      for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
        const expected = Math.min(60, duration * fraction * speed);
        expect(clipSourceTime({ inPoint: 0, duration, speed }, duration * fraction)).toBeCloseTo(
          expected,
          5,
        );
      }
    }
  });
});
