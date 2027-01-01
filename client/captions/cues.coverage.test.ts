import { describe, expect, test } from "vitest";
import { MAX_SUBTITLE_CUES } from "../../shared/features/subtitles";
import {
  CUE_MAX_CHARS,
  WINDOW_SECONDS,
  captionOperation,
  captionRoom,
  chunksToCues,
  clipAudioSlice,
  planWindows,
} from "./cues";

const clip = { start: 0, duration: 10, inPoint: 0 };

describe("chunksToCues edge cases", () => {
  test("no chunks, or only non-speech, gives no cues", () => {
    expect(chunksToCues([], clip)).toEqual([]);
    expect(
      chunksToCues(
        [
          { timestamp: [0, 1], text: "[BLANK_AUDIO]" },
          { timestamp: [1, 2], text: "(music)" },
          { timestamp: [2, 3], text: " *clicks* " },
          { timestamp: [3, 4], text: "♪ ♪" },
          { timestamp: [4, 5], text: "..." },
          { timestamp: [5, 6], text: "   " },
        ],
        clip,
      ),
    ).toEqual([]);
  });

  test("a bracket only counts as a marker when it wraps the whole text", () => {
    const cues = chunksToCues([{ timestamp: [0, 2], text: "He said [sic] twice" }], clip);
    expect(cues.map((cue) => cue.text)).toEqual(["He said [sic] twice"]);
  });

  test("whitespace inside text is collapsed", () => {
    const [cue] = chunksToCues([{ timestamp: [0, 2], text: "  a \n  b\t c " }], clip);
    expect(cue!.text).toBe("a b c");
  });

  test("negative starts are clamped to the clip start; starts past the clip are dropped", () => {
    const cues = chunksToCues(
      [
        { timestamp: [-3, 2], text: "early" },
        { timestamp: [12, 14], text: "late" },
      ],
      clip,
    );
    expect(cues).toEqual([{ start: 0, end: 2, text: "early" }]);
  });

  test("a zero or reversed chunk is dropped", () => {
    expect(
      chunksToCues(
        [
          { timestamp: [2, 2], text: "zero" },
          { timestamp: [4, 3], text: "back" },
        ],
        clip,
      ),
    ).toEqual([]);
  });

  test("an omitted speed is 1x and 2x halves the timeline length", () => {
    const chunk = [{ timestamp: [1, 2] as const, text: "hi there" }];
    const base = chunksToCues(chunk, clip);
    expect(base).toEqual([{ start: 1, end: 2, text: "hi there" }]);
    expect(chunksToCues(chunk, { ...clip, speed: 1 })).toEqual(base);
    expect(chunksToCues(chunk, { ...clip, speed: 2 })).toEqual([{ start: 0.5, end: 1, text: "hi there" }]);
  });

  test("maxChars controls splitting, and parts share the time in proportion with no gaps", () => {
    const text = "one two three four five six seven eight";
    expect(chunksToCues([{ timestamp: [0, 8], text }], clip)).toHaveLength(1);
    const cues = chunksToCues([{ timestamp: [0, 8], text }], clip, { maxChars: 15 });
    expect(cues.length).toBeGreaterThan(2);
    expect(cues.map((cue) => cue.text).join(" ")).toBe(text);
    expect(cues[0]!.start).toBe(0);
    expect(cues.at(-1)!.end).toBe(8);
    for (let index = 1; index < cues.length; index += 1)
      expect(cues[index]!.start).toBeCloseTo(cues[index - 1]!.end, 2);
    for (const cue of cues) expect(cue.text.length).toBeLessThanOrEqual(15);
  });

  test("a single word longer than the limit stays whole", () => {
    const word = "x".repeat(CUE_MAX_CHARS + 20);
    const cues = chunksToCues([{ timestamp: [0, 3], text: word }], clip);
    expect(cues).toEqual([{ start: 0, end: 3, text: word }]);
  });

  test("unsorted input comes out in time order and never overlaps", () => {
    const cues = chunksToCues(
      [
        { timestamp: [5, 7], text: "second" },
        { timestamp: [1, 6], text: "first" },
      ],
      clip,
    );
    expect(cues.map((cue) => cue.text)).toEqual(["first", "second"]);
    expect(cues[1]!.start).toBeGreaterThanOrEqual(cues[0]!.end);
  });
});

describe("caption operations and slices", () => {
  const cue = (n: number) => ({ start: n, end: n + 0.5, text: `c${n}` });

  test("captionOperation is a single add_subtitle up to the per-operation limit", () => {
    expect(captionOperation([cue(0)])).toMatchObject({ type: "add_subtitle" });
    const big = captionOperation(Array.from({ length: 450 }, (_, n) => cue(n)));
    expect(big.type).toBe("batch");
    if (big.type === "batch") {
      expect(big.operations.map((op) => op.cues.length)).toEqual([200, 200, 50]);
    }
  });

  test("captionRoom never goes negative", () => {
    expect(captionRoom(0)).toBe(MAX_SUBTITLE_CUES);
    expect(captionRoom(MAX_SUBTITLE_CUES - 5)).toBe(5);
    expect(captionRoom(MAX_SUBTITLE_CUES + 50)).toBe(0);
  });

  test("clipAudioSlice clamps to the audio, averages channels and honours speed", () => {
    const left = Float32Array.from([1, 1, 1, 1, 1, 1, 1, 1]);
    const right = Float32Array.from([0, 0, 0, 0, 0, 0, 0, 0]);
    const slice = clipAudioSlice([left, right], 4, { inPoint: 0.5, duration: 1, speed: 2 });
    expect(slice).toHaveLength(8 - 2); // from sample 2, wants 2 s of source = 8 samples, clamped at the end
    expect([...slice].every((value) => value === 0.5)).toBe(true);
    expect(clipAudioSlice([], 16000, { inPoint: 0, duration: 1 })).toHaveLength(0);
    expect(clipAudioSlice([left], 4, { inPoint: 10, duration: 1 })).toHaveLength(0);
  });

  test("planWindows keeps short audio whole and never makes a window longer than the limit", () => {
    const rate = 1000;
    expect(planWindows(new Float32Array(0), rate)).toEqual([[0, 0]]);
    const audio = new Float32Array(Math.round(100 * rate)).fill(0.5);
    const windows = planWindows(audio, rate);
    expect(windows.length).toBeGreaterThanOrEqual(4);
    expect(windows[0]![0]).toBe(0);
    expect(windows.at(-1)![1]).toBe(audio.length);
    for (let index = 0; index < windows.length; index += 1) {
      expect(windows[index]![1] - windows[index]![0]).toBeLessThanOrEqual(WINDOW_SECONDS * rate);
      if (index > 0) expect(windows[index]![0]).toBe(windows[index - 1]![1]);
    }
  });
});
