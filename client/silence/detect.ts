// Silence detection on decoded audio. Pure: it takes sample arrays and returns spans, so
// it is tested without a browser. The spans feed `remove_silences` (shared/features/
// silence-ops.ts); nothing here edits the project.
//
// Method: energy threshold. The audio is cut into 10 ms windows, each gets an RMS level in
// dBFS, and a run of windows below the threshold that lasts at least `minSeconds` is a
// silence. A run is shrunk by `paddingSeconds` on each side that touches sound, so words
// are not clipped. Background noise above the threshold counts as sound, so the threshold
// is the setting to raise for a noisy room; there is no model and no voice detection.

import {
  MIN_SILENCE_PIECE,
  MAX_SILENCE_SPANS,
  type SilenceSpan,
} from "../../shared/features/silence-ops";
import { sourceSpan } from "../../shared/features/speed";

export const SILENCE_RANGES = {
  thresholdDb: [-70, -10],
  minSeconds: [0.1, 10],
  paddingSeconds: [0, 1],
} as const;

export const SILENCE_DEFAULTS = { thresholdDb: -35, minSeconds: 0.4, paddingSeconds: 0.1 } as const;

export interface SilenceSettings {
  thresholdDb: number;
  minSeconds: number;
  paddingSeconds: number;
}

export const WINDOW_SECONDS = 0.01;

/** RMS level of each window, in dBFS (-Infinity for digital silence), over all channels. */
export function windowLevelsDb(
  channels: readonly Float32Array[],
  sampleRate: number,
  from = 0,
  to = channels[0]?.length ?? 0,
): Float32Array {
  const size = Math.max(1, Math.round(WINDOW_SECONDS * sampleRate));
  const end = Math.min(to, channels[0]?.length ?? 0);
  const count = Math.max(0, Math.ceil((end - from) / size));
  const levels = new Float32Array(count);
  for (let window = 0; window < count; window += 1) {
    const start = from + window * size;
    const stop = Math.min(end, start + size);
    let sum = 0;
    for (const channel of channels) {
      for (let index = start; index < stop; index += 1) sum += channel[index]! * channel[index]!;
    }
    const mean = sum / ((stop - start) * channels.length);
    levels[window] = mean > 0 ? 10 * Math.log10(mean) : Number.NEGATIVE_INFINITY;
  }
  return levels;
}

/** Runs of quiet windows lasting at least `minSeconds`, as [start, end) seconds. */
export function quietRuns(
  levels: Float32Array,
  thresholdDb: number,
  minSeconds: number,
): SilenceSpan[] {
  const runs: SilenceSpan[] = [];
  let begin = -1;
  const close = (stop: number) => {
    if (begin >= 0 && (stop - begin) * WINDOW_SECONDS >= minSeconds - 1e-9) {
      runs.push({ start: begin * WINDOW_SECONDS, end: stop * WINDOW_SECONDS });
    }
    begin = -1;
  };
  for (let index = 0; index < levels.length; index += 1) {
    if (levels[index]! < thresholdDb) {
      if (begin < 0) begin = index;
    } else close(index);
  }
  close(levels.length);
  return runs;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Silent spans of a media clip, in absolute timeline seconds. Only the part of the source
 * the clip plays is examined (its in point, length and speed).
 */
export function detectClipSilence(
  channels: readonly Float32Array[],
  sampleRate: number,
  clip: { start: number; duration: number; inPoint: number; speed?: number | undefined },
  settings: SilenceSettings,
): SilenceSpan[] {
  const total = channels[0]?.length ?? 0;
  const span = sourceSpan({ duration: clip.duration, speed: clip.speed });
  const from = Math.min(total, Math.max(0, Math.round(clip.inPoint * sampleRate)));
  const to = Math.min(total, Math.round((clip.inPoint + span) * sampleRate));
  if (to <= from) return [];
  const levels = windowLevelsDb(channels, sampleRate, from, to);
  const rangeSeconds = (to - from) / sampleRate;
  const speed = clip.speed && clip.speed > 0 ? clip.speed : 1;
  const spans: SilenceSpan[] = [];
  for (const run of quietRuns(levels, settings.thresholdDb, settings.minSeconds)) {
    // Padding only where sound is next to the run, not at the clip's own edges.
    const start = run.start <= 0 ? 0 : run.start + settings.paddingSeconds;
    const end =
      run.end >= rangeSeconds - WINDOW_SECONDS ? rangeSeconds : run.end - settings.paddingSeconds;
    const timelineStart = round3(clip.start + start / speed);
    const timelineEnd = round3(Math.min(clip.start + clip.duration, clip.start + end / speed));
    if (timelineEnd - timelineStart >= MIN_SILENCE_PIECE)
      spans.push({ start: timelineStart, end: timelineEnd });
  }
  return spans;
}

/** Total seconds the spans would remove. */
export function totalSilence(spans: readonly SilenceSpan[]): number {
  return spans.reduce((sum, span) => sum + (span.end - span.start), 0);
}

/**
 * The edit for these spans: one `remove_silences`, or a batch of them when the spans exceed
 * what one operation takes. Chunks run last-first so the earlier spans keep their positions.
 */
export function silenceOperation(
  clipId: string,
  spans: readonly SilenceSpan[],
  ripple = true,
):
  | { type: "remove_silences"; clipId: string; spans: SilenceSpan[]; ripple: boolean }
  | {
      type: "batch";
      operations: Array<{
        type: "remove_silences";
        clipId: string;
        spans: SilenceSpan[];
        ripple: boolean;
      }>;
    } {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const chunks: SilenceSpan[][] = [];
  for (let index = 0; index < sorted.length; index += MAX_SILENCE_SPANS) {
    chunks.push(sorted.slice(index, index + MAX_SILENCE_SPANS));
  }
  const operations = chunks
    .toReversed()
    .map((chunk) => ({ type: "remove_silences" as const, clipId, spans: chunk, ripple }));
  return operations.length === 1 ? operations[0]! : { type: "batch", operations };
}
