import { describe, expect, test } from "vitest";
import { BEAT_DEFAULTS, beatOperations, detectClipBeats } from "./detect";

const RATE = 8000;

/** A quiet bed with short loud clicks at the given source seconds. */
function clicks(seconds: number, at: number[]): Float32Array[] {
  const data = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < data.length; i += 1) data[i] = 0.002 * Math.sin(i / 7);
  for (const time of at) {
    const start = Math.round(time * RATE);
    for (let i = 0; i < 400 && start + i < data.length; i += 1)
      data[start + i] = 0.6 * Math.sin(i / 3) * (1 - i / 400);
  }
  return [data];
}

describe("detectClipBeats", () => {
  const clip = { start: 10, duration: 4, inPoint: 0 };

  test("finds each loud hit once, on the timeline", () => {
    const beats = detectClipBeats(clicks(4, [0.5, 1.5, 2.5, 3.5]), RATE, clip, BEAT_DEFAULTS);
    expect(beats).toHaveLength(4);
    [10.5, 11.5, 12.5, 13.5].forEach((expected, i) =>
      expect(Math.abs(beats[i]! - expected)).toBeLessThan(0.03),
    );
  });

  test("keeps hits closer than the minimum gap as one", () => {
    const beats = detectClipBeats(clicks(4, [1, 1.1, 3]), RATE, clip, {
      ...BEAT_DEFAULTS,
      minGapSeconds: 0.3,
    });
    expect(beats).toHaveLength(2);
  });

  test("silence and steady noise produce none", () => {
    expect(detectClipBeats([new Float32Array(RATE * 4)], RATE, clip, BEAT_DEFAULTS)).toEqual([]);
  });

  test("honours the clip's in point, speed and the marker limit", () => {
    const beats = detectClipBeats(
      clicks(6, [3, 4, 5]),
      RATE,
      { start: 0, duration: 1.5, inPoint: 2.5, speed: 2 },
      BEAT_DEFAULTS,
    );
    expect(beats.map((b) => Math.round(b * 100) / 100)).toEqual([0.25, 0.75, 1.25]); // source 3, 4, 5 s at 2x from 2.5 s
    expect(detectClipBeats(clicks(4, [0.5, 1.5, 2.5]), RATE, clip, BEAT_DEFAULTS, 2)).toHaveLength(
      2,
    );
  });

  test("beatOperations chunks 20 markers per batch", () => {
    const ops = beatOperations(Array.from({ length: 45 }, (_, i) => i));
    expect(ops.map((op) => op.operations.length)).toEqual([20, 20, 5]);
    expect(ops[2]!.operations[4]!.label).toBe("Beat 45");
  });
});
