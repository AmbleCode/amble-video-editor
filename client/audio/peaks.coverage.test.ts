import { describe, expect, test } from "vitest";
import type { VideoAsset } from "../../shared/editor";
import {
  PEAK_MAX_BYTES,
  PEAK_MAX_SECONDS,
  PeaksStore,
  barsForRange,
  canDrawWaveform,
  computePeaks,
  peaksKey,
} from "./peaks";

const asset = (over: Partial<VideoAsset> = {}) =>
  ({
    id: "a",
    kind: "audio",
    bytes: 1000,
    duration: 10,
    missing: false,
    source: { kind: "store", key: "k" },
    ...over,
  }) as VideoAsset;

describe("computePeaks", () => {
  test("takes the largest absolute sample per bin across channels", () => {
    const left = new Float32Array(8).fill(0);
    const right = new Float32Array(8).fill(0);
    left[1] = -0.5;
    right[6] = 0.9;
    const peaks = computePeaks([left, right], 4);
    expect([...peaks].map((p) => Math.round(p * 10) / 10)).toEqual([0.5, 0, 0, 0.9]);
  });

  test("empty audio gives a flat line, loud audio is capped at 1", () => {
    expect([...computePeaks([], 3)]).toEqual([0, 0, 0]);
    expect([...computePeaks([new Float32Array(0)], 2)]).toEqual([0, 0]);
    expect(computePeaks([Float32Array.of(3, -4)], 1)[0]).toBe(1);
  });

  test("fewer samples than bins still gives every bin a value without reading past the end", () => {
    const peaks = computePeaks([Float32Array.of(0.2, 0.4)], 8);
    expect(peaks).toHaveLength(8);
    expect(Math.max(...peaks)).toBeCloseTo(0.4, 6);
    for (const value of peaks) expect(Number.isFinite(value)).toBe(true);
  });

  test("a shorter second channel is tolerated", () => {
    const peaks = computePeaks([new Float32Array(100), new Float32Array(10).fill(1)], 10);
    expect(peaks[0]).toBe(1);
    expect(peaks[9]).toBe(0);
  });
});

describe("barsForRange", () => {
  const peaks = Float32Array.from([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]);
  test("takes the maximum of the bins each bar covers", () => {
    const bars = barsForRange({ peaks, assetDuration: 8, from: 0, span: 8, count: 4 });
    expect(bars.map((b) => Math.round(b * 10) / 10)).toEqual([0.2, 0.4, 0.6, 0.8]);
  });
  test("only the part the clip shows, optionally reversed", () => {
    const bars = barsForRange({ peaks, assetDuration: 8, from: 4, span: 4, count: 2 });
    expect(bars.map((b) => Math.round(b * 10) / 10)).toEqual([0.6, 0.8]);
    const reversed = barsForRange({ peaks, assetDuration: 8, from: 4, span: 4, count: 2, reverse: true });
    expect(reversed.map((b) => Math.round(b * 10) / 10)).toEqual([0.8, 0.6]);
  });
  test("bad input gives no bars and ranges past the end clamp", () => {
    expect(barsForRange({ peaks, assetDuration: 0, from: 0, span: 1, count: 3 })).toEqual([]);
    expect(barsForRange({ peaks, assetDuration: 8, from: 0, span: 1, count: 0 })).toEqual([]);
    expect(barsForRange({ peaks: new Float32Array(0), assetDuration: 8, from: 0, span: 1, count: 2 })).toEqual([]);
    const past = barsForRange({ peaks, assetDuration: 8, from: 20, span: 4, count: 2 });
    expect(past).toHaveLength(2);
    for (const bar of past) expect(bar).toBeCloseTo(0.8, 6);
  });
});

describe("canDrawWaveform and peaksKey", () => {
  test("decides which assets get a waveform", () => {
    expect(canDrawWaveform(asset())).toBe(true);
    expect(canDrawWaveform(asset({ kind: "video" }))).toBe(true);
    expect(canDrawWaveform(asset({ kind: "image" }))).toBe(false);
    expect(canDrawWaveform(asset({ missing: true }))).toBe(false);
    expect(canDrawWaveform(asset({ bytes: PEAK_MAX_BYTES + 1 }))).toBe(false);
    expect(canDrawWaveform(asset({ duration: PEAK_MAX_SECONDS + 1 }))).toBe(false);
    expect(canDrawWaveform(asset({ duration: null }))).toBe(true);
  });
  test("the key separates projects, assets and origins", () => {
    const source = { id: "p1", browser: {} as never, resolve: async () => "" };
    expect(peaksKey(source, asset())).toBe("p1|a|k");
    expect(peaksKey(source, asset({ source: { kind: "workspace", path: "/x.wav" } as never }))).toBe(
      "p1|a|/x.wav",
    );
  });
});

describe("PeaksStore", () => {
  const peak = (n: number) => Float32Array.of(n);

  test("loads once, caches, and evicts the least recently used", async () => {
    const store = new PeaksStore(2);
    let loads = 0;
    const load = (n: number) => async () => {
      loads += 1;
      return peak(n);
    };
    expect(await store.request("a", load(1)).promise).toEqual(peak(1));
    await store.request("b", load(2)).promise;
    store.peek("a"); // a is now the most recent
    await store.request("c", load(3)).promise;
    expect(store.size).toBe(2);
    expect(store.peek("b")).toBeUndefined();
    expect(store.peek("a")).toBeDefined();
    await store.request("a", load(9)).promise;
    expect(loads).toBe(3);
  });

  test("concurrent requests for one key share a single load", async () => {
    const store = new PeaksStore();
    let loads = 0;
    const load = async () => {
      loads += 1;
      return peak(1);
    };
    const [one, two] = [store.request("k", load), store.request("k", load)];
    expect(await one.promise).toEqual(peak(1));
    expect(await two.promise).toEqual(peak(1));
    expect(loads).toBe(1);
  });

  test("a cancelled request resolves null, and a job nobody wants is skipped", async () => {
    const store = new PeaksStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = store.request("slow", async () => {
      await gate;
      return peak(1);
    });
    let secondLoads = 0;
    const second = store.request("other", async () => {
      secondLoads += 1;
      return peak(2);
    });
    second.cancel();
    second.cancel(); // idempotent
    release();
    expect(await first.promise).toEqual(peak(1));
    expect(await second.promise).toBeNull();
    expect(secondLoads).toBe(0);
    expect(store.size).toBe(1);
  });

  test("a failure is remembered for the retry window, then tried again", async () => {
    let now = 0;
    const store = new PeaksStore(4, 1000, () => now);
    let attempts = 0;
    const flaky = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("busy");
      return peak(5);
    };
    expect(await store.request("k", flaky).promise).toBeNull();
    now = 500;
    expect(await store.request("k", flaky).promise).toBeNull();
    expect(attempts).toBe(1);
    now = 1500;
    expect(await store.request("k", flaky).promise).toEqual(peak(5));
    expect(attempts).toBe(2);
  });

  test("clear forgets cached peaks and failures", async () => {
    const store = new PeaksStore();
    await store.request("k", async () => peak(1)).promise;
    store.clear();
    expect(store.size).toBe(0);
  });
});
