import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  type EditorDocument,
} from "../../shared/editor";
import { captionOperation, captionRoom, chunksToCues, clipAudioSlice } from "./cues";

const clip = { start: 10, duration: 20, inPoint: 5 };

describe("speech to captions", () => {
  test("maps recogniser times onto the timeline from the clip start", () => {
    const cues = chunksToCues(
      [
        { timestamp: [0, 2.5], text: " Hello there." },
        { timestamp: [3, 6], text: " This is a test." },
      ],
      clip,
    );
    expect(cues).toEqual([
      { start: 10, end: 12.5, text: "Hello there." },
      { start: 13, end: 16, text: "This is a test." },
    ]);
  });

  test("speed compresses source time, and cues are clamped to the clip", () => {
    const cues = chunksToCues(
      [
        { timestamp: [0, 4], text: "fast start" },
        { timestamp: [30, 60], text: "past the end" },
      ],
      { start: 0, duration: 10, inPoint: 0, speed: 2 },
    );
    expect(cues[0]).toEqual({ start: 0, end: 2, text: "fast start" });
    // Source 30-60 s is timeline 15-30 s, outside a 10 s clip.
    expect(cues).toHaveLength(1);
  });

  test("a stretch with no end runs to the next one or to the end of the audio", () => {
    const cues = chunksToCues(
      [
        { timestamp: [0, null], text: "first" },
        { timestamp: [4, null], text: "last" },
      ],
      { start: 0, duration: 9, inPoint: 0 },
    );
    expect(cues).toEqual([
      { start: 0, end: 4, text: "first" },
      { start: 4, end: 9, text: "last" },
    ]);
  });

  test("silence and noise markers are dropped", () => {
    const cues = chunksToCues(
      [
        { timestamp: [0, 2], text: " [BLANK_AUDIO]" },
        { timestamp: [2, 4], text: " (music)" },
        { timestamp: [4, 5], text: " ♪" },
        { timestamp: [5, 6], text: " *clicks*" },
        { timestamp: [6, 8], text: " Real words." },
      ],
      clip,
    );
    expect(cues.map((cue) => cue.text)).toEqual(["Real words."]);
  });

  test("a long stretch is split at word boundaries, covering the same time without gaps", () => {
    const text =
      "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen";
    const cues = chunksToCues(
      [{ timestamp: [0, 10], text }],
      { start: 0, duration: 30, inPoint: 0 },
      { maxChars: 40 },
    );
    expect(cues.length).toBeGreaterThan(2);
    expect(cues.every((cue) => cue.text.length <= 40)).toBe(true);
    expect(cues.map((cue) => cue.text).join(" ")).toBe(text);
    expect(cues[0]!.start).toBe(0);
    expect(cues.at(-1)!.end).toBeCloseTo(10, 2);
    for (let index = 1; index < cues.length; index += 1)
      expect(cues[index]!.start).toBeCloseTo(cues[index - 1]!.end, 2);
  });

  test("overlapping model output is made sequential and slivers are dropped", () => {
    const cues = chunksToCues(
      [
        { timestamp: [0, 3], text: "a b" },
        { timestamp: [2.5, 5], text: "c d" },
        { timestamp: [5, 5.03], text: "x" },
      ],
      { start: 0, duration: 30, inPoint: 0 },
    );
    expect(cues).toEqual([
      { start: 0, end: 3, text: "a b" },
      { start: 3, end: 5, text: "c d" },
    ]);
  });
});

describe("audio slice and edit", () => {
  test("mixes to mono and cuts the part of the source the clip plays", () => {
    const left = Float32Array.from({ length: 160 }, (_, index) => index);
    const right = Float32Array.from({ length: 160 }, () => 0);
    const slice = clipAudioSlice([left, right], 16, { inPoint: 2, duration: 3, speed: 2 });
    // 3 s at 2x covers 6 s of source from 2 s: samples 32 to 128 at 16 Hz.
    expect(slice).toHaveLength(96);
    expect(slice[0]).toBe(16); // (32 + 0) / 2
    expect(slice[95]).toBeCloseTo(127 / 2);
  });

  const NOW = "2026-11-04T00:00:00.000Z";
  const apply = (document: EditorDocument, operation: ReturnType<typeof captionOperation>) =>
    applyEditorOperation(document, operation, {
      now: NOW,
      actor: "manual",
      id: (() => {
        let n = 0;
        return () => `c${++n}`;
      })(),
    });

  test("the cues land through add_subtitle as one history step, even past 200", () => {
    const base = defaultEditorDocument(NOW);
    const few = chunksToCues([{ timestamp: [0, 2], text: "hello world" }], {
      start: 0,
      duration: 5,
      inPoint: 0,
    });
    const one = captionOperation(few);
    expect(one.type).toBe("add_subtitle");
    const result = apply(base, one);
    expect(result.document.subtitles).toHaveLength(1);
    expect(result.document.revision).toBe(base.revision + 1);

    const many = Array.from({ length: 450 }, (_, index) => ({
      start: index,
      end: index + 0.8,
      text: `cue ${index}`,
    }));
    const batch = captionOperation(many);
    expect(batch.type).toBe("batch");
    const big = apply(base, batch);
    expect(big.document.subtitles).toHaveLength(450);
    expect(big.document.revision).toBe(base.revision + 1);
  });

  test("room left in the project is reported", () => {
    expect(captionRoom(0)).toBe(2000);
    expect(captionRoom(1990)).toBe(10);
    expect(captionRoom(2500)).toBe(0);
  });
});
