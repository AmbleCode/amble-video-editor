// Ported from Augani/openreel-video packages/core/src/text/subtitle-engine.test.ts @367d7e90
// (MIT, Copyright (c) 2024-2026 Augustus Otu and Contributors; see LICENSE-openreel), adapted to
// parseSubtitles in shared/features/subtitle-formats.ts. Cues use { start, end, text } and the
// parser reports a skipped count instead of an error list. Upstream's caption reflow helpers
// have no Amble counterpart (cue splitting lives in client/captions/cues.ts).
import { describe, expect, test } from "vitest";
import { parseSubtitles, parseTimestamp } from "./subtitle-formats";

describe("subtitle parsing (OpenReel subtitle-engine)", () => {
  test("parses indexed SRT captions with comma and dot milliseconds", () => {
    const result = parseSubtitles(
      "1\n00:00:01,000 --> 00:00:03,250\nA first caption\n\n2\n00:00:04.5 --> 00:00:06.000\nA second caption",
    );
    expect(result.format).toBe("srt");
    expect(result.cues).toHaveLength(2);
    expect(result.cues[0]).toMatchObject({ text: "A first caption", start: 1, end: 3.25 });
    expect(result.cues[1]!.start).toBe(4.5);
  });

  test("parses WEBVTT cue ids, cue settings and plain-text markup", () => {
    const result = parseSubtitles(
      "WEBVTT\n\nintro\n00:01.000 --> 00:03.500 align:middle\n<v Alex>Hello &amp; <b>welcome</b></v>",
    );
    expect(result.format).toBe("vtt");
    expect(result.skipped).toBe(0);
    expect(result.cues).toHaveLength(1);
    expect(result.cues[0]).toMatchObject({ text: "Hello & welcome", start: 1, end: 3.5 });
  });

  test("rejects invalid time ranges but keeps valid cues", () => {
    const result = parseSubtitles(
      "1\n00:00:03,000 --> 00:00:02,000\nBad\n\n2\n00:00:04,000 --> 00:00:05,000\nGood",
    );
    expect(result.cues.map((cue) => cue.text)).toEqual(["Good"]);
    expect(result.skipped).toBe(1);
  });

  test("supports VTT timestamps without hours", () => {
    expect(parseTimestamp("01:02.250")).toBe(62.25);
  });
});
