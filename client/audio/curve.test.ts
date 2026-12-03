import { describe, expect, test } from "vitest";
import type { DomAudioParam } from "../dom";
import {
  contextTime,
  curveValueAt,
  duckCurve,
  fadeCurve,
  mergeIntervals,
  scheduleCurve,
  sliceCurve,
} from "./curve";
import { barsForRange, computePeaks, PeaksStore } from "./peaks";
import { fillImpulse, impulseLength } from "./impulse";
import {
  envelopeBars,
  formatValue,
  parseTyped,
  ratioFromValue,
  valueFromRatio,
} from "./slider-math";

class RecordingParam implements DomAudioParam {
  value = 1;
  events: Array<[string, number, number]> = [];
  setValueAtTime(value: number, time: number) {
    this.events.push(["set", value, time]);
    return this;
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.events.push(["ramp", value, time]);
    return this;
  }
  cancelScheduledValues(time: number) {
    this.events.push(["cancel", 0, time]);
    return this;
  }
  setTargetAtTime() {
    return this;
  }
}

describe("fade curve", () => {
  test("rises over the fade-in, holds, and falls over the fade-out in timeline seconds", () => {
    const curve = fadeCurve({ start: 10, duration: 8, fadeIn: 2, fadeOut: 3 })!;
    expect(curve).toEqual([
      { time: 10, value: 0 },
      { time: 12, value: 1 },
      { time: 15, value: 1 },
      { time: 18, value: 0 },
    ]);
    expect(curveValueAt(curve, 9)).toBe(0);
    expect(curveValueAt(curve, 11)).toBeCloseTo(0.5, 9);
    expect(curveValueAt(curve, 13.5)).toBe(1);
    expect(curveValueAt(curve, 16.5)).toBeCloseTo(0.5, 9);
    expect(curveValueAt(curve, 99)).toBe(0);
  });

  test("one-sided fades and no fades", () => {
    expect(fadeCurve({ start: 0, duration: 4, fadeIn: 0, fadeOut: 0 })).toBeNull();
    const out = fadeCurve({ start: 0, duration: 4, fadeIn: 0, fadeOut: 1 })!;
    expect(out).toEqual([
      { time: 0, value: 1 },
      { time: 3, value: 1 },
      { time: 4, value: 0 },
    ]);
    const full = fadeCurve({ start: 0, duration: 4, fadeIn: 2, fadeOut: 2 })!;
    // The fades meet at 2 s: a single peak, no duplicate point.
    expect(full.filter((point) => point.time === 2)).toHaveLength(1);
    expect(curveValueAt(full, 2)).toBe(1);
  });

  test("slicing from mid-fade starts at the interpolated level", () => {
    const curve = fadeCurve({ start: 0, duration: 10, fadeIn: 4, fadeOut: 0 })!;
    const sliced = sliceCurve(curve, 1);
    expect(sliced[0]).toEqual({ time: 1, value: 0.25 });
    expect(sliced[1]).toEqual({ time: 4, value: 1 });
  });

  test("scheduleCurve writes set + linear ramps against the context clock", () => {
    const param = new RecordingParam();
    const curve = fadeCurve({ start: 10, duration: 8, fadeIn: 2, fadeOut: 3 })!;
    scheduleCurve(param, curve, { timeline: 10, context: 100 });
    expect(param.events).toEqual([
      ["cancel", 0, 100],
      ["set", 0, 100],
      ["ramp", 1, 102],
      ["ramp", 1, 105],
      ["ramp", 0, 108],
    ]);
    // Starting 1 s in: the first event is the mid-fade value, then the rest.
    const later = new RecordingParam();
    scheduleCurve(later, curve, { timeline: 11, context: 50 });
    expect(later.events[1]).toEqual(["set", 0.5, 50]);
    expect(later.events[2]).toEqual(["ramp", 1, 51]);
    expect(contextTime({ timeline: 11, context: 50 }, 13)).toBe(52);
  });

  test("a step (two points at one time) is written as a set, not a ramp", () => {
    const param = new RecordingParam();
    scheduleCurve(
      param,
      [
        { time: 0, value: 1 },
        { time: 1, value: 1 },
        { time: 1, value: 0.2 },
      ],
      {
        timeline: 0,
        context: 0,
      },
    );
    expect(param.events.at(-1)).toEqual(["set", 0.2, 1]);
  });
});

describe("ducking curve", () => {
  test("dips to 1 - amount, landing exactly when the voice starts, and releases after it ends", () => {
    const curve = duckCurve({
      voices: [{ start: 5, end: 8 }],
      amount: 0.6,
      attack: 0.5,
      release: 1,
    })!;
    expect(curve).toEqual([
      { time: 4.5, value: 1 },
      { time: 5, value: 0.4 },
      { time: 8, value: 0.4 },
      { time: 9, value: 1 },
    ]);
    expect(curveValueAt(curve, 0)).toBe(1);
    expect(curveValueAt(curve, 4.75)).toBeCloseTo(0.7, 9);
    expect(curveValueAt(curve, 6)).toBeCloseTo(0.4, 9);
    expect(curveValueAt(curve, 8.5)).toBeCloseTo(0.7, 9);
    expect(curveValueAt(curve, 20)).toBe(1);
  });

  test("voices closer than attack + release are bridged so the level does not pump", () => {
    const apart = duckCurve({
      voices: [
        { start: 2, end: 3 },
        { start: 3.5, end: 5 },
      ],
      amount: 0.5,
      attack: 0.5,
      release: 1,
    })!;
    // Gap 0.5 <= 1.5: one continuous dip from 1.5 to 6.
    expect(apart.filter((point) => point.value === 0.5).map((point) => point.time)).toEqual([2, 5]);
    const far = duckCurve({
      voices: [
        { start: 2, end: 3 },
        { start: 10, end: 11 },
      ],
      amount: 0.5,
      attack: 0.5,
      release: 1,
    })!;
    expect(far.filter((point) => point.value === 1)).toHaveLength(4);
  });

  test("a voice already talking when the clip starts begins fully ducked, never earlier than the clip", () => {
    const curve = duckCurve({
      voices: [{ start: 3, end: 6 }],
      amount: 0.5,
      attack: 0.4,
      release: 0.4,
      notBefore: 3,
    })!;
    expect(curve[0]).toEqual({ time: 3, value: 0.5 });
    const partial = duckCurve({
      voices: [{ start: 3.1, end: 6 }],
      amount: 0.5,
      attack: 0.4,
      release: 0.4,
      notBefore: 3,
    })!;
    // The attack is compressed into the 0.1 s before the voice.
    expect(partial[0]).toEqual({ time: 3, value: 1 });
    expect(partial[1]).toEqual({ time: 3.1, value: 0.5 });
  });

  test("no voices or zero amount means no ducking", () => {
    expect(duckCurve({ voices: [], amount: 0.5, attack: 0.1, release: 0.1 })).toBeNull();
    expect(
      duckCurve({ voices: [{ start: 0, end: 1 }], amount: 0, attack: 0.1, release: 0.1 }),
    ).toBeNull();
  });

  test("zero attack and release make hard steps", () => {
    const curve = duckCurve({ voices: [{ start: 1, end: 2 }], amount: 1, attack: 0, release: 0 })!;
    expect(curve).toEqual([
      { time: 1, value: 1 },
      { time: 1, value: 0 },
      { time: 2, value: 0 },
      { time: 2, value: 1 },
    ]);
    const param = new RecordingParam();
    scheduleCurve(param, curve, { timeline: 0, context: 0 });
    expect(param.events).toEqual([
      ["cancel", 0, 0],
      ["set", 1, 0],
      ["ramp", 1, 1],
      ["set", 0, 1],
      ["ramp", 0, 2],
      ["set", 1, 2],
    ]);
  });

  test("mergeIntervals sorts, drops empty ones and merges within the gap", () => {
    expect(
      mergeIntervals(
        [
          { start: 5, end: 6 },
          { start: 1, end: 2 },
          { start: 2.2, end: 3 },
          { start: 9, end: 9 },
        ],
        0.25,
      ),
    ).toEqual([
      { start: 1, end: 3 },
      { start: 5, end: 6 },
    ]);
  });
});

describe("peaks", () => {
  test("computePeaks takes the loudest absolute sample per bin across channels", () => {
    const left = new Float32Array([0, 0.5, 0, 0, -0.25, 0, 0, 0]);
    const right = new Float32Array([0, 0, 0, -0.75, 0, 0, 0, 0.1]);
    expect(Array.from(computePeaks([left, right], 4))).toEqual([
      0.5, 0.75, 0.25, 0.10000000149011612,
    ]);
    expect(Array.from(computePeaks([], 3))).toEqual([0, 0, 0]);
    expect(computePeaks([new Float32Array([2, -3])], 1)[0]).toBe(1);
  });

  test("barsForRange covers the clip's slice of the asset, reversed when asked", () => {
    const peaks = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]);
    const bars = barsForRange({ peaks, assetDuration: 8, from: 2, span: 4, count: 2 });
    expect(bars[0]).toBeCloseTo(0.4, 6);
    expect(bars[1]).toBeCloseTo(0.6, 6);
    const reversed = barsForRange({
      peaks,
      assetDuration: 8,
      from: 2,
      span: 4,
      count: 2,
      reverse: true,
    });
    expect(reversed[0]).toBeCloseTo(0.6, 6);
    expect(reversed[1]).toBeCloseTo(0.4, 6);
    expect(barsForRange({ peaks, assetDuration: 0, from: 0, span: 4, count: 2 })).toEqual([]);
    // A span past the end of the asset stays in range.
    expect(barsForRange({ peaks, assetDuration: 8, from: 6, span: 10, count: 3 })).toHaveLength(3);
  });

  test("PeaksStore caches, evicts the least recently used and shares one load", async () => {
    const store = new PeaksStore(2);
    let loads = 0;
    const load = (value: number) => async () => {
      loads += 1;
      return new Float32Array([value]);
    };
    const [a1, a2] = [store.request("a", load(1)), store.request("a", load(1))];
    expect((await a1.promise)![0]).toBe(1);
    expect((await a2.promise)![0]).toBe(1);
    expect(loads).toBe(1);
    await store.request("b", load(2)).promise;
    store.peek("a"); // touch a, so b is the oldest
    await store.request("c", load(3)).promise;
    expect(store.size).toBe(2);
    expect(store.peek("b")).toBeUndefined();
    expect(store.peek("a")).toBeDefined();
    expect(store.peek("c")).toBeDefined();
  });

  test("a cancelled request that has not started never decodes, and failures are not retried", async () => {
    const store = new PeaksStore(4);
    let loads = 0;
    const slow = store.request("slow", async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      loads += 1;
      return new Float32Array([1]);
    });
    const skipped = store.request("skipped", async () => {
      loads += 1;
      return new Float32Array([2]);
    });
    skipped.cancel();
    expect(await skipped.promise).toBeNull();
    await slow.promise;
    expect(loads).toBe(1);
    expect(store.peek("skipped")).toBeUndefined();

    let attempts = 0;
    const bad = () =>
      store.request("bad", async () => {
        attempts += 1;
        throw new Error("VIDEO_EDITOR_AUDIO_DECODE");
      });
    expect(await bad().promise).toBeNull();
    expect(await bad().promise).toBeNull();
    expect(attempts).toBe(1);
    // After the retry window a failed asset is tried again (the host may have been busy).
    let clock = 0;
    const retrying = new PeaksStore(4, 1000, () => clock);
    let tries = 0;
    const flaky = () =>
      retrying.request("flaky", async () => {
        tries += 1;
        if (tries === 1) throw new Error("VIDEO_EDITOR_MEDIA_DISPOSED");
        return new Float32Array([1]);
      });
    expect(await flaky().promise).toBeNull();
    clock = 500;
    expect(await flaky().promise).toBeNull();
    expect(tries).toBe(1);
    clock = 1600;
    expect((await flaky().promise)![0]).toBe(1);
    expect(tries).toBe(2);
  });
});

describe("reverb impulse", () => {
  test("is deterministic, bounded, decaying and decorrelated between channels", () => {
    const length = impulseLength(48_000, 1.5);
    expect(length).toBe(72_000);
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    fillImpulse(left, 0);
    fillImpulse(right, 1);
    const again = new Float32Array(length);
    fillImpulse(again, 0);
    expect(Array.from(again.subarray(0, 50))).toEqual(Array.from(left.subarray(0, 50)));
    expect(Array.from(right.subarray(0, 50))).not.toEqual(Array.from(left.subarray(0, 50)));
    const energy = (data: Float32Array, from: number, to: number) => {
      let sum = 0;
      for (let index = from; index < to; index += 1) sum += data[index]! * data[index]!;
      return sum / (to - from);
    };
    expect(energy(left, 0, 7200)).toBeGreaterThan(energy(left, length - 7200, length) * 50);
    expect(Math.max(...Array.from(left).map(Math.abs))).toBeLessThanOrEqual(1);
  });
});

describe("slider maths", () => {
  test("maps position to stepped values and back", () => {
    expect(valueFromRatio(0.5, -24, 24, 0.5)).toBe(0);
    expect(valueFromRatio(0, 0, 200, 1)).toBe(0);
    expect(valueFromRatio(1, 0, 200, 1)).toBe(200);
    expect(valueFromRatio(0.333, 0, 1, 0.01)).toBe(0.33);
    expect(valueFromRatio(2, 0, 10, 1)).toBe(10);
    expect(ratioFromValue(0, -1, 1)).toBe(0.5);
    expect(ratioFromValue(5, 0, 0)).toBe(0);
  });

  test("parses typed text with units and clamps", () => {
    expect(parseTyped("6 dB", -24, 24)).toBe(6);
    expect(parseTyped("-30", -24, 24)).toBe(-24);
    expect(parseTyped("+2.5", -24, 24)).toBe(2.5);
    expect(parseTyped("0.25 s", 0, 2)).toBe(0.25);
    expect(parseTyped("150 %", 0, 200, "%")).toBe(150);
    expect(parseTyped("4.0 : 1", 1, 20, ": 1")).toBe(4);
    expect(parseTyped("abc", 0, 1)).toBeNull();
    expect(parseTyped("", 0, 1)).toBeNull();
  });

  test("formats values and draws the fade envelope", () => {
    expect(formatValue(3, "dB")).toBe("+3.0 dB");
    expect(formatValue(-6, "dB")).toBe("-6.0 dB");
    expect(formatValue(0.25, "s", 2)).toBe("0.25 s");
    expect(formatValue(150, "%", 0)).toBe("150 %");
    const bars = envelopeBars({ duration: 10, fadeIn: 5, fadeOut: 0, count: 10 });
    expect(bars[0]!).toBeLessThan(bars[4]!);
    expect(bars[9]).toBe(1);
    expect(envelopeBars({ duration: 10, fadeIn: 0, fadeOut: 0, count: 4 })).toEqual([1, 1, 1, 1]);
  });
});
