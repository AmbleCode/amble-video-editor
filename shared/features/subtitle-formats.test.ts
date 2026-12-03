import { describe, expect, test } from "vitest";
import {
  cleanCueText,
  formatSrt,
  formatTimestamp,
  formatVtt,
  parseSubtitles,
  parseTimestamp,
} from "./subtitle-formats";

describe("timestamps", () => {
  test("parse hh:mm:ss,mmm, dots, short WebVTT form and millisecond rounding", () => {
    expect(parseTimestamp("00:00:01,500")).toBe(1.5);
    expect(parseTimestamp("00:00:01.500")).toBe(1.5);
    expect(parseTimestamp("01:02.250")).toBe(62.25);
    expect(parseTimestamp("1:02:03,004")).toBe(3723.004);
    expect(parseTimestamp("00:00:01,5")).toBe(1.5);
    expect(parseTimestamp("00:00:01,05")).toBe(1.05);
    expect(parseTimestamp("00:00:01,0005")).toBe(1.001);
    expect(parseTimestamp("00:00:01,9996")).toBe(2);
    expect(parseTimestamp("00:00:01")).toBe(1);
    for (const bad of [
      "",
      "abc",
      "00:60:00,000",
      "00:00:61,000",
      "99:99:99:99",
      "-1:00:00,000",
      "00:00:01,x",
    ]) {
      expect(parseTimestamp(bad), bad).toBeNull();
    }
  });

  test("format pads and rounds to milliseconds", () => {
    expect(formatTimestamp(0, ",")).toBe("00:00:00,000");
    expect(formatTimestamp(3723.0045, ".")).toBe("01:02:03.005");
    expect(formatTimestamp(59.9996, ",")).toBe("00:01:00,000");
    expect(formatTimestamp(-4, ",")).toBe("00:00:00,000");
    expect(formatTimestamp(360000, ",")).toBe("100:00:00,000");
  });
});

describe("cue text cleaning", () => {
  test("strips tags but keeps text, decodes entities and removes ASS overrides", () => {
    expect(cleanCueText("<b>Bold</b> and <i>italic</i>")).toBe("Bold and italic");
    expect(cleanCueText('<font color="#ff0000">red</font>')).toBe("red");
    expect(cleanCueText("<v Alice>Hello</v>\n<c.yellow.bg_black>there</c>")).toBe("Hello\nthere");
    expect(cleanCueText("one <00:00:01.000>two <00:00:02.000>three")).toBe("one two three");
    expect(cleanCueText("{\\an8}Top text")).toBe("Top text");
    expect(cleanCueText("Tom &amp; Jerry &lt;3 &#39;quotes&#39; &quot;x&quot; &nbsp;y")).toBe(
      "Tom & Jerry <3 'quotes' \"x\" y",
    );
    expect(cleanCueText("&lt;b&gt;literal&lt;/b&gt;")).toBe("<b>literal</b>");
    expect(cleanCueText("  a   b  \n\n  c ")).toBe("a b\nc");
    expect(cleanCueText("1 < 2 and 3 > 2")).toBe("1 < 2 and 3 > 2");
    expect(cleanCueText("a&#0;b &#x1F600; &unknown;")).toBe("ab \u{1F600} &unknown;");
  });
});

const SRT = `1
00:00:01,000 --> 00:00:03,500
Hello <i>world</i>

2
00:00:04,000 --> 00:00:06,000
Line one
Line two

3
00:00:05,500 --> 00:00:07,000
Overlapping cue
`;

describe("parseSubtitles (SRT)", () => {
  test("reads cues, strips tags and keeps overlaps", () => {
    const result = parseSubtitles(SRT);
    expect(result.format).toBe("srt");
    expect(result.cues).toEqual([
      { start: 1, end: 3.5, text: "Hello world" },
      { start: 4, end: 6, text: "Line one\nLine two" },
      { start: 5.5, end: 7, text: "Overlapping cue" },
    ]);
    expect(result.skipped).toBe(0);
  });

  test("handles CRLF, CR, a BOM, extra blank lines and a missing trailing newline", () => {
    const messy = `﻿${SRT.replace(/\n/g, "\r\n")}`.replace(/\r\n$/, "");
    expect(parseSubtitles(messy).cues).toHaveLength(3);
    expect(parseSubtitles(SRT.replace(/\n/g, "\r")).cues).toHaveLength(3);
    expect(parseSubtitles(`\n\n\n${SRT}\n\n\n\n`).cues).toHaveLength(3);
  });

  test("works without counters and with dots or short fractions", () => {
    const text =
      "00:00:01.5 --> 00:00:02.25\nNo counter\n\n7\n00:00:03,000 --> 00:00:04,000\nCounter";
    expect(parseSubtitles(text).cues).toEqual([
      { start: 1.5, end: 2.25, text: "No counter" },
      { start: 3, end: 4, text: "Counter" },
    ]);
  });

  test("skips and counts blocks with bad timing, reversed range or empty text, and keeps the rest", () => {
    const text = [
      "1\n00:00:05,000 --> 00:00:04,000\nreversed",
      "2\n00:00:05,000 --> 00:00:05,000\nzero length",
      "3\nnot a time --> 00:00:06,000\nbad start",
      "4\n00:00:06,000 --> 00:00:07,000\n<i></i>",
      "garbage block with no timing",
      "5\n00:00:08,000 --> 00:00:09,000\nkept",
    ].join("\n\n");
    const result = parseSubtitles(text);
    expect(result.cues).toEqual([{ start: 8, end: 9, text: "kept" }]);
    expect(result.skipped).toBe(5);
  });

  test("truncates very long cue text to the stored limit", () => {
    const result = parseSubtitles(`1\n00:00:01,000 --> 00:00:02,000\n${"x".repeat(900)}`);
    expect(result.cues[0]!.text).toHaveLength(500);
    expect(result.truncated).toBe(1);
  });

  test("empty and non-subtitle input give no cues", () => {
    expect(parseSubtitles("").cues).toEqual([]);
    expect(parseSubtitles("just some prose\nwith lines").cues).toEqual([]);
  });
});

describe("parseSubtitles (WebVTT)", () => {
  const VTT = `WEBVTT - a title
Kind: captions
Language: en

NOTE this is a comment
spanning two lines

STYLE
::cue { color: red }

REGION
id:r1

intro
00:01.000 --> 00:03.000 align:start position:10%
<v Speaker>Hello &amp; welcome</v>

00:00:04.000 --> 00:00:05.500
Second <c.loud>cue</c>
`;

  test("skips header, NOTE, STYLE and REGION blocks, ids and cue settings", () => {
    const result = parseSubtitles(VTT);
    expect(result.format).toBe("vtt");
    expect(result.cues).toEqual([
      { start: 1, end: 3, text: "Hello & welcome" },
      { start: 4, end: 5.5, text: "Second cue" },
    ]);
    expect(result.skipped).toBe(0);
  });

  test("a bare WEBVTT file with CRLF and BOM parses", () => {
    const text = "﻿WEBVTT\r\n\r\n00:00:01.000 --> 00:00:02.000\r\nHi\r\n";
    expect(parseSubtitles(text).cues).toEqual([{ start: 1, end: 2, text: "Hi" }]);
  });
});

describe("writers", () => {
  const cues = [
    { start: 1, end: 3.5, text: "Hello" },
    { start: 4.0004, end: 6, text: "Line one\n\n  \nLine two" },
  ];

  test("SRT output numbers cues, uses commas and collapses blank lines inside a cue", () => {
    expect(formatSrt(cues)).toBe(
      "1\n00:00:01,000 --> 00:00:03,500\nHello\n\n2\n00:00:04,000 --> 00:00:06,000\nLine one\nLine two\n",
    );
  });

  test("VTT output has the header, dots and escapes & and <", () => {
    expect(formatVtt([{ start: 0, end: 1, text: "a < b & c" }])).toBe(
      "WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.000\na &lt; b &amp; c\n",
    );
  });

  test("round trips through both formats", () => {
    const original = [
      { start: 0.5, end: 2, text: "Tom & Jerry <3" },
      { start: 2, end: 3.25, text: "two\nlines" },
      { start: 2.5, end: 4, text: "overlap" },
    ];
    for (const format of [formatSrt, formatVtt]) {
      const reparsed = parseSubtitles(format(original));
      expect(reparsed.cues).toEqual(original);
    }
  });

  test("an empty list writes an empty SRT and a bare VTT header", () => {
    expect(formatSrt([])).toBe("");
    expect(formatVtt([])).toBe("WEBVTT\n\n");
  });
});
