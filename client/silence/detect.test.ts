import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  type EditorDocument,
  type MediaClip,
} from "../../shared/editor";
import { MAX_SILENCE_SPANS } from "../../shared/features/silence-ops";
import {
  SILENCE_DEFAULTS,
  detectClipSilence,
  quietRuns,
  silenceOperation,
  totalSilence,
  windowLevelsDb,
} from "./detect";

const RATE = 8000;

/** Speech-like bursts: a 440 Hz tone at `amplitude` where `loud` says so, quiet elsewhere. */
function signal(
  seconds: number,
  loud: Array<[number, number]>,
  amplitude = 0.3,
  noise = 0,
): Float32Array[] {
  const length = Math.round(seconds * RATE);
  const data = new Float32Array(length);
  let seed = 7;
  for (let index = 0; index < length; index += 1) {
    const time = index / RATE;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    data[index] = noise * ((seed / 0xffffffff) * 2 - 1);
    if (loud.some(([from, to]) => time >= from && time < to)) {
      data[index] += amplitude * Math.sin(2 * Math.PI * 440 * time);
    }
  }
  return [data];
}

const clip = { start: 0, duration: 10, inPoint: 0 };

describe("silence detection", () => {
  test("finds the quiet gaps between sounds and keeps padding around the sound", () => {
    // Sound 0-2, silence 2-5, sound 5-8, silence 8-10 (to the end of the clip).
    const spans = detectClipSilence(
      signal(10, [
        [0, 2],
        [5, 8],
      ]),
      RATE,
      clip,
      SILENCE_DEFAULTS,
    );
    expect(spans).toHaveLength(2);
    expect(spans[0]!.start).toBeCloseTo(2.1, 1); // padding 0.1 after the sound
    expect(spans[0]!.end).toBeCloseTo(4.9, 1); // and before the next sound
    expect(spans[1]!.start).toBeCloseTo(8.1, 1);
    expect(spans[1]!.end).toBe(10); // no padding at the clip's own end
  });

  test("leading silence runs to the clip start without padding there", () => {
    const spans = detectClipSilence(signal(10, [[3, 10]]), RATE, clip, SILENCE_DEFAULTS);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.start).toBe(0);
    expect(spans[0]!.end).toBeCloseTo(2.9, 1);
  });

  test("gaps shorter than the minimum are ignored", () => {
    const gap = signal(10, [
      [0, 4],
      [4.3, 10],
    ]);
    expect(detectClipSilence(gap, RATE, clip, SILENCE_DEFAULTS)).toEqual([]);
    expect(
      detectClipSilence(gap, RATE, clip, {
        ...SILENCE_DEFAULTS,
        minSeconds: 0.2,
        paddingSeconds: 0,
      }),
    ).toHaveLength(1);
  });

  test("the threshold decides what counts as quiet: room noise needs a higher one", () => {
    const noisy = signal(
      10,
      [
        [0, 2],
        [6, 10],
      ],
      0.3,
      0.02,
    ); // noise around -39 dBFS RMS
    expect(detectClipSilence(noisy, RATE, clip, { ...SILENCE_DEFAULTS, thresholdDb: -50 })).toEqual(
      [],
    );
    const found = detectClipSilence(noisy, RATE, clip, { ...SILENCE_DEFAULTS, thresholdDb: -25 });
    expect(found).toHaveLength(1);
    expect(found[0]!.start).toBeCloseTo(2.1, 1);
  });

  test("only the part of the source the clip plays is examined, mapped to the timeline", () => {
    // Source: sound 0-4, silence 4-9, sound 9-12. The clip plays source 3-11 at 1x from 20 s.
    const spans = detectClipSilence(
      signal(12, [
        [0, 4],
        [9, 12],
      ]),
      RATE,
      { start: 20, duration: 8, inPoint: 3 },
      { ...SILENCE_DEFAULTS, paddingSeconds: 0 },
    );
    expect(spans).toHaveLength(1);
    expect(spans[0]!.start).toBeCloseTo(21, 1); // source 4 -> timeline 20 + (4 - 3)
    expect(spans[0]!.end).toBeCloseTo(26, 1); // source 9 -> 26
  });

  test("speed compresses source time onto the timeline", () => {
    // 2x: 10 s of source plays in 5 s. Silence 4-8 in the source is 2-4 on the timeline.
    const spans = detectClipSilence(
      signal(10, [
        [0, 4],
        [8, 10],
      ]),
      RATE,
      { start: 0, duration: 5, inPoint: 0, speed: 2 },
      { ...SILENCE_DEFAULTS, paddingSeconds: 0, minSeconds: 0.2 },
    );
    expect(spans).toHaveLength(1);
    expect(spans[0]!.start).toBeCloseTo(2, 1);
    expect(spans[0]!.end).toBeCloseTo(4, 1);
  });

  test("silence everywhere is one span for the whole clip, and no quiet is none", () => {
    const quiet = detectClipSilence([new Float32Array(10 * RATE)], RATE, clip, SILENCE_DEFAULTS);
    expect(quiet).toEqual([{ start: 0, end: 10 }]);
    expect(detectClipSilence(signal(10, [[0, 10]]), RATE, clip, SILENCE_DEFAULTS)).toEqual([]);
    expect(detectClipSilence([new Float32Array(0)], RATE, clip, SILENCE_DEFAULTS)).toEqual([]);
  });

  test("window levels and runs behave at the edges", () => {
    const levels = windowLevelsDb(signal(1, [[0, 0.5]]), RATE);
    expect(levels).toHaveLength(100);
    expect(levels[0]!).toBeGreaterThan(-20);
    expect(levels[99]!).toBe(Number.NEGATIVE_INFINITY);
    expect(quietRuns(levels, -35, 0.3)).toEqual([{ start: 0.5, end: 1 }]);
    expect(
      totalSilence([
        { start: 1, end: 2.5 },
        { start: 4, end: 5 },
      ]),
    ).toBe(2.5);
  });
});

describe("applying detected silence", () => {
  const NOW = "2026-11-04T00:00:00.000Z";
  let id = 0;
  const context = () => ({ now: NOW, actor: "manual" as const, id: () => `d${++id}` });

  function documentWithClip(duration: number): { document: EditorDocument; clipId: string } {
    id = 0;
    let document: EditorDocument = {
      ...defaultEditorDocument(NOW),
      assets: [
        {
          id: "a",
          kind: "video",
          name: "t",
          mime: "video/mp4",
          bytes: 1,
          duration: 600,
          width: 640,
          height: 360,
          missing: false,
          source: { kind: "store", key: "k" },
        },
      ],
    };
    document = applyEditorOperation(
      document,
      { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration, inPoint: 0 },
      context(),
    ).document;
    return { document, clipId: document.clips[0]!.id };
  }

  test("detected spans, applied, shorten the clip by exactly the silence found", () => {
    const { document, clipId } = documentWithClip(10);
    const spans = detectClipSilence(
      signal(10, [
        [0, 2],
        [5, 8],
      ]),
      RATE,
      { start: 0, duration: 10, inPoint: 0 },
      SILENCE_DEFAULTS,
    );
    const result = applyEditorOperation(document, silenceOperation(clipId, spans), context());
    const total = (result.document.clips as MediaClip[]).reduce((sum, c) => sum + c.duration, 0);
    expect(total).toBeCloseTo(10 - totalSilence(spans), 2);
    expect(result.document.revision).toBe(document.revision + 1);
  });

  test("a large result is split into last-first chunks that apply as one history entry", () => {
    const { document, clipId } = documentWithClip(400);
    // 250 half-second silences, one every 1.6 seconds, across the 400 s clip.
    const spans = Array.from({ length: 250 }, (_, index) => ({
      start: index * 1.6 + 1,
      end: index * 1.6 + 1.5,
    }));
    const operation = silenceOperation(clipId, spans);
    expect(operation.type).toBe("batch");
    if (operation.type !== "batch") return;
    expect(operation.operations).toHaveLength(2);
    expect(operation.operations[0]!.spans).toHaveLength(250 - MAX_SILENCE_SPANS); // the later 50
    expect(operation.operations[0]!.spans[0]!.start).toBeGreaterThan(
      operation.operations[1]!.spans.at(-1)!.start,
    );
    const result = applyEditorOperation(document, operation, context());
    expect(result.document.revision).toBe(document.revision + 1);
    const total = (result.document.clips as MediaClip[]).reduce((sum, c) => sum + c.duration, 0);
    expect(total).toBeCloseTo(400 - 250 * 0.5, 2);
  });
});
