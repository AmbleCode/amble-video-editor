import { describe, expect, test } from "vitest";
import { BEAT_DEFAULTS, BEAT_RANGES, beatOperations, detectClipBeats, onsetStrength, pickBeats } from "./detect";

const RATE = 8000;

function bed(seconds: number, hits: Array<[number, number]>): Float32Array[] {
  const data = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < data.length; i += 1) data[i] = 0.002 * Math.sin(i / 7);
  for (const [time, amplitude] of hits) {
    const start = Math.round(time * RATE);
    for (let i = 0; i < 400 && start + i < data.length; i += 1)
      data[start + i] = amplitude * Math.sin(i / 3) * (1 - i / 400);
  }
  return [data];
}

describe("onsetStrength", () => {
  test("is the dB rise over the recent past, never negative", () => {
    const strength = onsetStrength(Float32Array.from([-60, -60, -60, -20, -20, -60]));
    expect(strength[0]).toBe(0); // no past
    expect(strength[1]).toBe(0);
    expect(strength[3]).toBeCloseTo(40, 6);
    expect(strength[5]).toBe(0); // falling is not an onset
  });

  test("digital silence is floored at -80 dB instead of producing infinities", () => {
    const strength = onsetStrength(Float32Array.from([Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, -10]));
    expect(strength[2]).toBeCloseTo(70, 6);
    for (const value of strength) expect(Number.isFinite(value)).toBe(true);
    expect(onsetStrength(new Float32Array(0))).toHaveLength(0);
  });
});

describe("pickBeats", () => {
  test("ignores rises under 3 dB however flat the rest is", () => {
    const strength = new Float32Array(100);
    strength[50] = 2.9;
    expect(pickBeats(strength, { sensitivity: 1, minGapSeconds: 0.15 })).toEqual([]);
    strength[50] = 3.1;
    expect(pickBeats(strength, { sensitivity: 1, minGapSeconds: 0.15 })).toEqual([50]);
  });

  test("higher sensitivity admits weaker hits among strong ones", () => {
    const strength = new Float32Array(1000);
    for (let at = 40; at < 1000; at += 40) strength[at] = 200;
    strength[420] = 8; // far enough from its neighbours to stand alone
    const low = pickBeats(strength, { sensitivity: 0, minGapSeconds: 0.15 });
    const high = pickBeats(strength, { sensitivity: 1, minGapSeconds: 0.15 });
    expect(low).not.toContain(420);
    expect(high).toContain(420);
  });

  test("two hits closer than the gap keep the stronger", () => {
    const strength = new Float32Array(200);
    strength[50] = 10;
    strength[60] = 20;
    expect(pickBeats(strength, { sensitivity: 0.5, minGapSeconds: 0.3 })).toEqual([60]);
    strength[60] = 8;
    expect(pickBeats(strength, { sensitivity: 0.5, minGapSeconds: 0.3 })).toEqual([50]);
  });

  test("out of range sensitivity is clamped", () => {
    const strength = new Float32Array(100);
    strength[40] = 50;
    expect(pickBeats(strength, { sensitivity: 9, minGapSeconds: 0.2 })).toEqual([40]);
    expect(pickBeats(strength, { sensitivity: -9, minGapSeconds: 0.2 })).toEqual([40]);
    expect(pickBeats(new Float32Array(0), BEAT_DEFAULTS)).toEqual([]);
  });
});

describe("detectClipBeats edge cases", () => {
  const clip = { start: 0, duration: 3, inPoint: 0 };

  test("defaults sit inside the documented ranges", () => {
    expect(BEAT_DEFAULTS.sensitivity).toBeGreaterThanOrEqual(BEAT_RANGES.sensitivity[0]);
    expect(BEAT_DEFAULTS.sensitivity).toBeLessThanOrEqual(BEAT_RANGES.sensitivity[1]);
    expect(BEAT_DEFAULTS.minGapSeconds).toBeGreaterThanOrEqual(BEAT_RANGES.minGapSeconds[0]);
  });

  test("no channels, an in point past the audio, or a zero duration finds nothing", () => {
    expect(detectClipBeats([], RATE, clip, BEAT_DEFAULTS)).toEqual([]);
    expect(detectClipBeats(bed(3, [[1, 0.6]]), RATE, { ...clip, inPoint: 50 }, BEAT_DEFAULTS)).toEqual([]);
    expect(detectClipBeats(bed(3, [[1, 0.6]]), RATE, { ...clip, duration: 0 }, BEAT_DEFAULTS)).toEqual([]);
  });

  test("a limit of zero or less returns nothing, and the earliest beats are kept", () => {
    const audio = bed(4, [[0.5, 0.6], [1.5, 0.6], [2.5, 0.6]]);
    const full = { start: 0, duration: 4, inPoint: 0 };
    expect(detectClipBeats(audio, RATE, full, BEAT_DEFAULTS, 0)).toEqual([]);
    expect(detectClipBeats(audio, RATE, full, BEAT_DEFAULTS, -3)).toEqual([]);
    const all = detectClipBeats(audio, RATE, full, BEAT_DEFAULTS);
    expect(detectClipBeats(audio, RATE, full, BEAT_DEFAULTS, 2)).toEqual(all.slice(0, 2));
  });

  test("beat times are rounded to the millisecond and sorted", () => {
    const times = detectClipBeats(bed(4, [[0.5, 0.6], [1.5, 0.6], [2.5, 0.6]]), RATE, { start: 3.0004, duration: 4, inPoint: 0 }, BEAT_DEFAULTS);
    for (const time of times) expect(Math.abs(time * 1000 - Math.round(time * 1000))).toBeLessThan(1e-6);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  test("beatOperations on nothing is nothing; ids stay unique in order", () => {
    expect(beatOperations([])).toEqual([]);
    const ops = beatOperations([1, 2, 3]);
    expect(ops).toEqual([
      {
        type: "batch",
        operations: [
          { type: "add_marker", time: 1, label: "Beat 1" },
          { type: "add_marker", time: 2, label: "Beat 2" },
          { type: "add_marker", time: 3, label: "Beat 3" },
        ],
      },
    ]);
  });
});
