// Stream E: SRT and WebVTT reading and writing as pure functions. Original work.
//
// Reading is forgiving on purpose (real files are messy) and reports what it skipped:
//   - a leading byte-order mark and any mix of CRLF / CR / LF line endings are accepted
//   - SRT blocks: optional counter line, `00:00:01,500 --> 00:00:03,000`; the comma or a dot
//     both work, hours are optional (WebVTT short form), missing or short fractions are
//     read as decimal fractions (",5" is 500 ms) and every time is rounded to a millisecond
//   - WebVTT: the WEBVTT header, NOTE / STYLE / REGION blocks and cue identifiers are
//     skipped, cue settings after the timing ("align:start position:10%") are ignored
//   - cue text: tags such as <b>, <i>, <u>, <font ...>, <c.class>, <v Name>, <ruby>, and
//     inline <00:00:01.000> timestamps are removed (their text stays), ASS-style {\an8}
//     overrides are removed, the common HTML entities are decoded
//   - overlapping cues are kept as they are (two speakers can be on screen together)
//   - cues whose end is not after their start, or whose text is empty after cleaning, are
//     skipped and counted
// Writing produces plain cues; WebVTT output escapes & and <.

export interface ParsedCue {
  /** Seconds, rounded to a millisecond. */
  start: number;
  end: number;
  text: string;
}

export interface SubtitleParseResult {
  format: "srt" | "vtt";
  cues: ParsedCue[];
  /** Blocks skipped because they had no usable timing, range or text. */
  skipped: number;
  /** Cues whose text was cut to the stored limit. */
  truncated: number;
}

export const MAX_CUE_TEXT = 500;
const MAX_SECONDS = 24 * 3600;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  lrm: "",
  rlm: "",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,6});/g, (whole, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      if (
        !Number.isFinite(code) ||
        code < 32 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff)
      )
        return "";
      return String.fromCodePoint(code);
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? whole : named;
  });
}

function stripControlCharacters(value: string): string {
  let output = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x08 || code === 0x0b || code === 0x0c || (code >= 0x0e && code < 0x20)) continue;
    if (code === 0x7f) continue;
    output += character;
  }
  return output;
}

/** Strips markup from one cue's text and normalises whitespace per line. */
export function cleanCueText(raw: string): string {
  const noTags = raw
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<\/?[A-Za-z][^<>]*>|<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>/g, "");
  const decoded = decodeEntities(noTags);
  return decoded
    .split("\n")
    .map((line) =>
      stripControlCharacters(line)
        .replace(/[ \t]+/g, " ")
        .trim(),
    )
    .filter((line) => line.length > 0)
    .join("\n");
}

const TIME = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,9}))?$/;

/** `hh:mm:ss,mmm` / `mm:ss.mmm` to seconds, or null. */
export function parseTimestamp(value: string): number | null {
  const match = TIME.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (minutes > 59 || seconds > 59) return null;
  const fraction = match[4] ? Number(`0.${match[4]}`) : 0;
  const total = hours * 3600 + minutes * 60 + seconds + fraction;
  if (!Number.isFinite(total) || total > MAX_SECONDS) return null;
  return Math.round(total * 1000) / 1000;
}

const TIMING = /^\s*(\S+)\s*-->\s*(\S+)(?:\s.*)?$/;

export function parseSubtitles(input: string): SubtitleParseResult {
  const text = input.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const isVtt = /^WEBVTT(?:[ \t\n]|$)/.test(text.trimStart());
  const blocks = text.split(/\n[ \t]*\n+/);
  const cues: ParsedCue[] = [];
  let skipped = 0;
  let truncated = 0;
  for (const block of blocks) {
    const lines = block.split("\n");
    // Drop leading empty lines the split can leave behind.
    while (lines.length > 0 && lines[0]!.trim() === "") lines.shift();
    if (lines.length === 0) continue;
    const first = lines[0]!.trim();
    if (isVtt && /^(WEBVTT|NOTE|STYLE|REGION)(?:[ \t]|$)/.test(first)) continue;
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex === -1 || timingIndex > 1) {
      // A counter-only or garbage block with no timing line.
      if (!/^\d+$/.test(lines.join("").trim())) skipped += 1;
      continue;
    }
    const timing = TIMING.exec(lines[timingIndex]!);
    const start = timing ? parseTimestamp(timing[1]!) : null;
    const end = timing ? parseTimestamp(timing[2]!) : null;
    if (start === null || end === null || end <= start) {
      skipped += 1;
      continue;
    }
    let cueText = cleanCueText(lines.slice(timingIndex + 1).join("\n"));
    if (cueText.length === 0) {
      skipped += 1;
      continue;
    }
    if (cueText.length > MAX_CUE_TEXT) {
      cueText = cueText.slice(0, MAX_CUE_TEXT).trimEnd();
      truncated += 1;
    }
    cues.push({ start, end, text: cueText });
  }
  return { format: isVtt ? "vtt" : "srt", cues, skipped, truncated };
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, "0");
}

/** Seconds to `hh:mm:ss<separator>mmm`, rounded to a millisecond. */
export function formatTimestamp(seconds: number, separator: "," | "."): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const totalSeconds = (totalMs - ms) / 1000;
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}${separator}${pad(ms, 3)}`;
}

function bodyLines(text: string): string {
  // A blank line would end the cue in both formats.
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

export function formatSrt(cues: readonly ParsedCue[]): string {
  return cues
    .map(
      (cue, index) =>
        `${index + 1}\n${formatTimestamp(cue.start, ",")} --> ${formatTimestamp(cue.end, ",")}\n${bodyLines(cue.text)}\n`,
    )
    .join("\n");
}

export function formatVtt(cues: readonly ParsedCue[]): string {
  const body = cues
    .map((cue, index) => {
      const text = bodyLines(cue.text).replace(/&/g, "&amp;").replace(/</g, "&lt;");
      return `${index + 1}\n${formatTimestamp(cue.start, ".")} --> ${formatTimestamp(cue.end, ".")}\n${text}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${body}`;
}
