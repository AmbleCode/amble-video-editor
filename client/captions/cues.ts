// Turning recognised speech into captions. Pure: no model, no browser.

import { MAX_CUES_PER_OPERATION, MAX_SUBTITLE_CUES } from "../../shared/features/subtitles";
import { sourceSpan } from "../../shared/features/speed";

/** What the recogniser returns for each stretch of speech: seconds from the start of the audio it was given. */
export interface SpeechChunk {
  timestamp: readonly [number, number | null];
  text: string;
}

export interface CaptionCue {
  start: number;
  end: number;
  text: string;
}

export interface CaptionClipTiming {
  start: number;
  duration: number;
  inPoint: number;
  speed?: number | undefined;
}

/** Cues longer than this are split at a word boundary, in proportion to time. */
export const CUE_MAX_CHARS = 84;
const MIN_CUE_SECONDS = 0.1;

/** Non-speech markers the model writes for silence and noise, e.g. [BLANK_AUDIO], (music), *clicks*. */
function isNonSpeech(text: string): boolean {
  const stripped = text.trim();
  return (
    stripped.length === 0 || /^[[(*♪].*[\])*♪]$/.test(stripped) || /^[\s♪.…-]+$/.test(stripped)
  );
}

function splitLong(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (current && current.length + 1 + word.length > maxChars) {
      lines.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  if (current) lines.push(current);
  return lines;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Captions on the timeline for the speech found in a clip's audio. `chunks` are relative
 * to the start of the audio slice the clip plays (its in point); speed maps source time to
 * timeline time. Times are clamped to the clip, silence markers are dropped, long
 * stretches are split, and nothing overlaps or runs backwards.
 */
export function chunksToCues(
  chunks: readonly SpeechChunk[],
  clip: CaptionClipTiming,
  options: { maxChars?: number } = {},
): CaptionCue[] {
  const maxChars = options.maxChars ?? CUE_MAX_CHARS;
  const speed = clip.speed && clip.speed > 0 ? clip.speed : 1;
  const sourceLength = sourceSpan({ duration: clip.duration, speed: clip.speed });
  const clipEnd = clip.start + clip.duration;
  const cues: CaptionCue[] = [];
  chunks.forEach((chunk, index) => {
    const text = chunk.text.replace(/\s+/g, " ").trim();
    if (isNonSpeech(text)) return;
    const from = Math.max(0, chunk.timestamp[0]);
    // The last stretch may have no end: it runs to the next one, or to the end of the audio.
    const to = chunk.timestamp[1] ?? chunks[index + 1]?.timestamp[0] ?? sourceLength;
    const start = clip.start + from / speed;
    const end = Math.min(clipEnd, clip.start + Math.min(to, sourceLength) / speed);
    if (start >= clipEnd || end - start <= 0) return;
    const parts = text.length > maxChars ? splitLong(text, maxChars) : [text];
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    let at = start;
    parts.forEach((part, partIndex) => {
      const share = ((end - start) * part.length) / total;
      const stop = partIndex === parts.length - 1 ? end : at + share;
      cues.push({ start: round3(at), end: round3(stop), text: part });
      at = stop;
    });
  });
  // Keep order, drop slivers, and never let a cue start before the previous one ended.
  cues.sort((a, b) => a.start - b.start);
  const out: CaptionCue[] = [];
  for (const cue of cues) {
    const previous = out[out.length - 1];
    const start = previous ? Math.max(cue.start, previous.end) : cue.start;
    if (cue.end - start >= MIN_CUE_SECONDS || (cue.end - start >= 0.02 && out.length === 0)) {
      out.push({ ...cue, start: round3(start) });
    }
  }
  return out;
}

export interface AddSubtitleOperation {
  type: "add_subtitle";
  cues: CaptionCue[];
}

/** The edit for these cues: one add_subtitle, or a batch of them past 200 cues. One history step either way. */
export function captionOperation(
  cues: readonly CaptionCue[],
): AddSubtitleOperation | { type: "batch"; operations: AddSubtitleOperation[] } {
  const operations: AddSubtitleOperation[] = [];
  for (let index = 0; index < cues.length; index += MAX_CUES_PER_OPERATION) {
    operations.push({
      type: "add_subtitle",
      cues: cues.slice(index, index + MAX_CUES_PER_OPERATION) as CaptionCue[],
    });
  }
  return operations.length === 1 ? operations[0]! : { type: "batch", operations };
}

/** How many cues can still be added (the project holds at most 2000). */
export function captionRoom(existing: number): number {
  return Math.max(0, MAX_SUBTITLE_CUES - existing);
}

/** Mono 16 kHz samples for the part of the source a clip plays. Channels are averaged. */
export function clipAudioSlice(
  channels: readonly Float32Array[],
  sampleRate: number,
  clip: { inPoint: number; duration: number; speed?: number | undefined },
): Float32Array {
  const total = channels[0]?.length ?? 0;
  const from = Math.min(total, Math.max(0, Math.round(clip.inPoint * sampleRate)));
  const to = Math.min(
    total,
    Math.round(
      (clip.inPoint + sourceSpan({ duration: clip.duration, speed: clip.speed })) * sampleRate,
    ),
  );
  const out = new Float32Array(Math.max(0, to - from));
  for (let index = 0; index < out.length; index += 1) {
    let sum = 0;
    for (const channel of channels) sum += channel[from + index]!;
    out[index] = sum / Math.max(1, channels.length);
  }
  return out;
}

/** The longest stretch given to the model at once (it works on 30 s windows). */
export const WINDOW_SECONDS = 29;
const SEARCH_BACK_SECONDS = 6;

/**
 * Where to cut long audio into windows of at most 29 s: each cut sits at the quietest
 * 20 ms in the last 6 s of its window, so a word is rarely split. Returns [start, end)
 * sample ranges that cover the audio exactly.
 */
export function planWindows(audio: Float32Array, sampleRate: number): Array<[number, number]> {
  const max = Math.round(WINDOW_SECONDS * sampleRate);
  const back = Math.round(SEARCH_BACK_SECONDS * sampleRate);
  const step = Math.max(1, Math.round(0.02 * sampleRate));
  const ranges: Array<[number, number]> = [];
  let start = 0;
  while (audio.length - start > max) {
    const from = start + max - back;
    let best = start + max;
    let quietest = Number.POSITIVE_INFINITY;
    for (let at = from; at + step <= start + max; at += step) {
      let sum = 0;
      for (let index = at; index < at + step; index += 1) sum += audio[index]! * audio[index]!;
      if (sum < quietest) {
        quietest = sum;
        best = at + Math.floor(step / 2);
      }
    }
    ranges.push([start, best]);
    start = best;
  }
  ranges.push([start, audio.length]);
  return ranges;
}
