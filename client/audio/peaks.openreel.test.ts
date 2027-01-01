// Ported from Augani/openreel-video apps/web/src/components/editor/timeline/utils.test.ts
// (getClipWaveformBarAmplitudes) @367d7e90 (MIT, Copyright (c) 2024-2026 Augustus Otu and
// Contributors; see LICENSE-openreel), adapted to barsForRange in client/audio/peaks.ts.
// Upstream takes the clip's in/out points and a `reversed` flag; Amble takes the source `from`
// and `span` and `reverse`. Amble returns an empty list while no peaks exist (upstream returns
// zero bars), because the waveform is simply not drawn until the decode finishes.
import { describe, expect, test } from "vitest";
import { barsForRange } from "./peaks";

describe("barsForRange (OpenReel getClipWaveformBarAmplitudes)", () => {
  test("silent buckets stay at zero", () => {
    expect(
      barsForRange({ peaks: new Float32Array(100), assetDuration: 10, from: 0, span: 10, count: 5 }),
    ).toEqual([0, 0, 0, 0, 0]);
  });

  test("does not invent a waveform while source data is unavailable", () => {
    expect(
      barsForRange({ peaks: new Float32Array(0), assetDuration: 10, from: 0, span: 10, count: 4 }),
    ).toEqual([]);
  });

  test("samples only the source range used by a trimmed clip", () => {
    const peaks = new Float32Array([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]);
    const bars = barsForRange({ peaks, assetDuration: 10, from: 2, span: 4, count: 4 });
    expect(bars).toHaveLength(4);
    [0.2, 0.3, 0.4, 0.5].forEach((value, index) => expect(bars[index]).toBeCloseTo(value, 6));
  });

  test("aggregates peaks and reverses their display order when needed", () => {
    const peaks = new Float32Array([0, 0.8, 0, 0.4]);
    const bars = barsForRange({ peaks, assetDuration: 4, from: 0, span: 4, count: 2, reverse: true });
    expect(bars[0]).toBeCloseTo(0.4, 6);
    expect(bars[1]).toBeCloseTo(0.8, 6);
  });

  test.each([false, true])("a reversed clip mirrors the forward bars (reversed: %s)", (reverse) => {
    const peaks = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]);
    const forward = barsForRange({ peaks, assetDuration: 8, from: 0, span: 8, count: 8 });
    const bars = barsForRange({ peaks, assetDuration: 8, from: 0, span: 8, count: 8, reverse });
    expect(bars).toEqual(reverse ? forward.toReversed() : forward);
  });
});
