import { describe, expect, test } from "vitest";
import {
  MAX_BOOST_DB,
  applyLimiter,
  applyMasterChain,
  describeMasterReport,
  integratedLoudness,
  samplePeakDb,
} from "./master";

const RATE = 48_000;

function sine(amplitude: number, seconds: number, frequency = 997): Float32Array[] {
  const length = Math.round(seconds * RATE);
  const channel = () => {
    const data = new Float32Array(length);
    for (let index = 0; index < length; index += 1)
      data[index] = amplitude * Math.sin((2 * Math.PI * frequency * index) / RATE);
    return data;
  };
  return [channel(), channel()];
}

/** Deterministic noise in [-1, 1]. */
function noise(amplitude: number, seconds: number): Float32Array[] {
  let seed = 12345;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  const length = Math.round(seconds * RATE);
  const channel = () => {
    const data = new Float32Array(length);
    for (let index = 0; index < length; index += 1) data[index] = amplitude * (random() * 2 - 1);
    return data;
  };
  return [channel(), channel()];
}

describe("integrated loudness (BS.1770)", () => {
  test("a stereo 997 Hz sine at -20 dBFS measures -20 LUFS", () => {
    expect(integratedLoudness(sine(0.1, 3), RATE)!).toBeCloseTo(-20, 0);
  });

  test("a full-scale mono 997 Hz sine measures -3.01 LUFS", () => {
    const [left] = sine(1, 3);
    const silent = new Float32Array(left!.length);
    expect(integratedLoudness([left!, silent], RATE)!).toBeCloseTo(-3.01, 1);
  });

  test("silence has no loudness", () => {
    expect(integratedLoudness([new Float32Array(RATE), new Float32Array(RATE)], RATE)).toBeNull();
    expect(integratedLoudness([new Float32Array(0)], RATE)).toBeNull();
  });

  test("the relative gate ignores a long quiet passage next to a loud one", () => {
    const loud = sine(0.1, 4);
    const quiet = sine(0.001, 20);
    const joined = [0, 1].map((channel) => {
      const data = new Float32Array(loud[0]!.length + quiet[0]!.length);
      data.set(loud[channel]!, 0);
      data.set(quiet[channel]!, loud[0]!.length);
      return data;
    });
    expect(integratedLoudness(joined, RATE)!).toBeCloseTo(-20, 0);
  });

  test("a clip shorter than one block is still measured", () => {
    expect(integratedLoudness(sine(0.1, 0.2), RATE)!).toBeCloseTo(-20, 0);
  });
});

describe("limiter", () => {
  test("no sample passes the ceiling, including peaks at the very start and end", () => {
    const channels = noise(3, 2);
    channels[0]![0] = 5;
    channels[1]![channels[1]!.length - 1] = -5;
    const ceiling = 10 ** (-1 / 20);
    const reduction = applyLimiter(channels, RATE, -1);
    expect(reduction).toBeGreaterThan(5);
    expect(samplePeakDb(channels)).toBeLessThanOrEqual(-1 + 1e-4);
    for (const channel of channels)
      for (const value of channel) expect(Math.abs(value)).toBeLessThanOrEqual(ceiling + 1e-6);
  });

  test("audio under the ceiling is untouched", () => {
    const channels = sine(0.5, 1);
    const before = channels.map((channel) => Float32Array.from(channel));
    expect(applyLimiter(channels, RATE, -1)).toBe(0);
    expect(channels[0]).toEqual(before[0]);
    expect(channels[1]).toEqual(before[1]);
  });

  test("the gain recovers after a peak instead of staying down", () => {
    const channels = sine(0.2, 2);
    channels[0]![RATE / 2] = 4; // one stray spike at 0.5 s
    const before = Float32Array.from(channels[0]!);
    applyLimiter(channels, RATE, -1);
    // Well after the release time the signal is back to unity gain.
    const index = Math.round(1.8 * RATE);
    expect(channels[0]![index]).toBeCloseTo(before[index]!, 5);
  });
});

describe("master chain", () => {
  test("normalising moves a quiet mix to the target", () => {
    const channels = sine(0.05, 3);
    const report = applyMasterChain(channels, RATE, {
      normalize: { targetLufs: -16 },
      limiter: null,
    });
    expect(report.inputLufs!).toBeCloseTo(-26, 0);
    expect(report.outputLufs!).toBeCloseTo(-16, 0);
    expect(report.gainDb).toBeCloseTo(10, 0);
    expect(report.heldBackByPeak).toBe(false);
    expect(integratedLoudness(channels, RATE)!).toBeCloseTo(-16, 0);
  });

  test("a loud mix is turned down to the target", () => {
    const channels = sine(0.5, 3);
    const report = applyMasterChain(channels, RATE, {
      normalize: { targetLufs: -23 },
      limiter: null,
    });
    expect(report.gainDb).toBeLessThan(0);
    expect(report.outputLufs!).toBeCloseTo(-23, 0);
  });

  test("without a limiter the boost is held back so nothing clips", () => {
    // A quiet bed with one loud click: low loudness, high peak.
    const channels = sine(0.01, 3);
    channels[0]![RATE] = 0.9;
    const report = applyMasterChain(channels, RATE, {
      normalize: { targetLufs: -16 },
      limiter: null,
    });
    expect(report.heldBackByPeak).toBe(true);
    expect(samplePeakDb(channels)).toBeLessThanOrEqual(1e-4);
    expect(report.outputLufs!).toBeLessThan(-16);
  });

  test("with the limiter on, the same mix reaches the target without passing the ceiling", () => {
    const channels = sine(0.01, 3);
    channels[0]![RATE] = 0.9;
    const report = applyMasterChain(channels, RATE, {
      normalize: { targetLufs: -16 },
      limiter: { ceilingDb: -1 },
    });
    expect(report.heldBackByPeak).toBe(false);
    expect(report.limiterReductionDb).toBeGreaterThan(1);
    expect(report.peakAfterDb).toBeLessThanOrEqual(-1 + 1e-4);
  });

  test("the boost is capped and silence is left alone", () => {
    const quiet = sine(0.001, 3); // -60 dBFS
    const report = applyMasterChain(quiet, RATE, { normalize: { targetLufs: -16 }, limiter: null });
    expect(report.gainDb).toBe(MAX_BOOST_DB);

    const silent = [new Float32Array(RATE), new Float32Array(RATE)];
    const silentReport = applyMasterChain(silent, RATE, {
      normalize: { targetLufs: -16 },
      limiter: null,
    });
    expect(silentReport.gainDb).toBe(0);
    expect(silentReport.inputLufs).toBeNull();
    expect(silent[0]!.every((value) => value === 0)).toBe(true);
  });

  test("with nothing enabled the signal is not changed", () => {
    const channels = noise(2, 1);
    const before = Float32Array.from(channels[0]!);
    applyMasterChain(channels, RATE, { normalize: null, limiter: null });
    expect(channels[0]).toEqual(before);
  });

  test("the notice names the measured and applied loudness", () => {
    const settings = { normalize: { targetLufs: -16 }, limiter: { ceilingDb: -1 } };
    const text = describeMasterReport(applyMasterChain(sine(0.05, 3), RATE, settings), settings);
    expect(text).toContain("-26.0 LUFS");
    expect(text).toContain("target -16 LUFS");
    expect(text).toContain("limiter did not need to act");
  });
});
