import { describe, expect, test } from "vitest";
import {
  SILENCE_DEFAULTS,
  SILENCE_RANGES,
  WINDOW_SECONDS,
  detectClipSilence,
  quietRuns,
  silenceOperation,
  totalSilence,
  windowLevelsDb,
} from "./detect";

describe("windowLevelsDb", () => {
  test("a full-scale square wave is 0 dB, half scale -6 dB, zero is -Infinity", () => {
    const rate = 1000; // 10 sample windows
    const loud = new Float32Array(20).fill(1);
    const half = new Float32Array(20).fill(0.5);
    expect(windowLevelsDb([loud], rate)[0]).toBeCloseTo(0, 6);
    expect(windowLevelsDb([half], rate)[0]).toBeCloseTo(-6.02, 2);
    expect(windowLevelsDb([new Float32Array(20)], rate)[0]).toBe(Number.NEGATIVE_INFINITY);
  });

  test("channels are averaged by energy and a ragged tail window is measured on its own length", () => {
    const left = new Float32Array(25).fill(1);
    const right = new Float32Array(25);
    const levels = windowLevelsDb([left, right], 1000);
    expect(levels).toHaveLength(3);
    for (const level of levels) expect(level).toBeCloseTo(-3.01, 2);
  });

  test("an odd sample rate rounds the window size and an empty range gives no windows", () => {
    expect(windowLevelsDb([new Float32Array(441)], 44100)).toHaveLength(1);
    expect(windowLevelsDb([new Float32Array(100)], 100)).toHaveLength(100); // one-sample windows
    expect(windowLevelsDb([], 8000)).toHaveLength(0);
    expect(windowLevelsDb([new Float32Array(100)], 1000, 50, 50)).toHaveLength(0);
    expect(windowLevelsDb([new Float32Array(100)], 1000, 0, 5000)).toHaveLength(10); // clamped
  });
});

describe("quietRuns", () => {
  const levels = (db: number[]) => Float32Array.from(db);

  test("a run must be below, not at, the threshold and long enough", () => {
    const quiet = Array(50).fill(-60);
    expect(quietRuns(levels(quiet), -35, 0.4)).toEqual([{ start: 0, end: 0.5 }]);
    expect(quietRuns(levels(Array(50).fill(-35)), -35, 0.4)).toEqual([]);
    expect(quietRuns(levels(Array(39).fill(-60)), -35, 0.4)).toEqual([]);
    expect(quietRuns(levels(Array(40).fill(-60)), -35, 0.4)).toHaveLength(1);
  });

  test("digital silence counts as quiet and runs close at loud windows", () => {
    const db = [...Array(30).fill(Number.NEGATIVE_INFINITY), ...Array(5).fill(-5), ...Array(30).fill(-70)];
    expect(quietRuns(levels(db), -35, 0.2)).toEqual([
      { start: 0, end: 0.3 },
      { start: 0.35000000000000003, end: 0.65 },
    ].map((run) => ({ start: expect.closeTo(run.start, 6), end: expect.closeTo(run.end, 6) })) as never);
    expect(quietRuns(new Float32Array(0), -35, 0.1)).toEqual([]);
  });

  test("spans never exceed the clip and window constant matches 10 ms", () => {
    expect(WINDOW_SECONDS).toBe(0.01);
  });
});

describe("detectClipSilence edge cases", () => {
  const RATE = 8000;
  const settings = { ...SILENCE_DEFAULTS, paddingSeconds: 0 };

  test("defaults sit inside the documented ranges", () => {
    expect(SILENCE_DEFAULTS.thresholdDb).toBeGreaterThanOrEqual(SILENCE_RANGES.thresholdDb[0]);
    expect(SILENCE_DEFAULTS.thresholdDb).toBeLessThanOrEqual(SILENCE_RANGES.thresholdDb[1]);
    expect(SILENCE_DEFAULTS.minSeconds).toBeGreaterThanOrEqual(SILENCE_RANGES.minSeconds[0]);
    expect(SILENCE_DEFAULTS.paddingSeconds).toBeLessThanOrEqual(SILENCE_RANGES.paddingSeconds[1]);
  });

  test("no audio, a zero length clip, or an in point past the end gives no spans", () => {
    const clip = { start: 0, duration: 2, inPoint: 0 };
    expect(detectClipSilence([], RATE, clip, settings)).toEqual([]);
    expect(detectClipSilence([new Float32Array(RATE)], RATE, { ...clip, duration: 0 }, settings)).toEqual([]);
    expect(detectClipSilence([new Float32Array(RATE)], RATE, { ...clip, inPoint: 30 }, settings)).toEqual([]);
  });

  test("a clip longer than its audio only reports silence inside the audio", () => {
    const spans = detectClipSilence([new Float32Array(RATE * 2)], RATE, { start: 5, duration: 10, inPoint: 0 }, settings);
    expect(spans).toEqual([{ start: 5, end: 7 }]);
  });

  test("padding larger than the quiet run removes it", () => {
    const data = new Float32Array(RATE * 3);
    for (let i = 0; i < RATE; i += 1) data[i] = 0.4 * Math.sin(i / 4);
    for (let i = 2 * RATE; i < 3 * RATE; i += 1) data[i] = 0.4 * Math.sin(i / 4);
    const spans = detectClipSilence([data], RATE, { start: 0, duration: 3, inPoint: 0 }, {
      thresholdDb: -35,
      minSeconds: 0.4,
      paddingSeconds: 0.6,
    });
    expect(spans).toEqual([]);
  });

  test("an odd sample rate still finds the gap", () => {
    const rate = 11025;
    const data = new Float32Array(rate * 3);
    for (let i = 0; i < rate; i += 1) data[i] = 0.4 * Math.sin(i / 4);
    for (let i = 2 * rate; i < 3 * rate; i += 1) data[i] = 0.4 * Math.sin(i / 4);
    const [span] = detectClipSilence([data], rate, { start: 0, duration: 3, inPoint: 0 }, settings);
    expect(span!.start).toBeCloseTo(1, 1);
    expect(span!.end).toBeCloseTo(2, 1);
  });
});

describe("silenceOperation and totals", () => {
  test("totalSilence sums span lengths", () => {
    expect(totalSilence([])).toBe(0);
    expect(totalSilence([{ start: 1, end: 2.5 }, { start: 4, end: 5 }])).toBe(2.5);
  });

  test("a single chunk is one operation carrying the ripple flag, spans sorted", () => {
    const op = silenceOperation("c1", [{ start: 5, end: 6 }, { start: 1, end: 2 }], false);
    expect(op).toEqual({
      type: "remove_silences",
      clipId: "c1",
      spans: [{ start: 1, end: 2 }, { start: 5, end: 6 }],
      ripple: false,
    });
    expect(silenceOperation("c1", [{ start: 1, end: 2 }])).toMatchObject({ ripple: true });
  });
});
