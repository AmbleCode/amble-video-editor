// Beat markers from decoded audio. Pure: sample arrays in, timeline times out, so it is
// tested without a browser. Nothing here edits the project; the times feed `add_marker`.
//
// Method: onset detection on short-window energy. Each 10 ms window gets an RMS level; the
// onset strength is how much the level rose over the previous few windows. A window is a beat
// when its strength is a local maximum, exceeds an adaptive threshold (a multiple of the local
// mean strength, scaled by sensitivity) and is at least `minGapSeconds` after the last beat.
// It follows loud hits (drums, claps, clicks). It does not find a tempo, a downbeat or the beat
// of music without clear transients, and it is not a substitute for a human ear.

import { MAX_MARKERS } from "../../shared/features/markers";
import { sourceSpan } from "../../shared/features/speed";
import { windowLevelsDb, WINDOW_SECONDS } from "../silence/detect";

export const BEAT_RANGES = {
  /** 0 finds only strong hits, 1 finds nearly every rise. */
  sensitivity: [0, 1],
  minGapSeconds: [0.15, 2],
} as const;

export const BEAT_DEFAULTS = { sensitivity: 0.5, minGapSeconds: 0.3 } as const;

export interface BeatSettings {
  sensitivity: number;
  minGapSeconds: number;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;
const FLOOR_DB = -80;
/** Windows compared against: 50 ms back. */
const LOOKBACK = 5;
/** Windows that form the local average: about 1.5 s each side. */
const LOCAL = 150;

/** Onset strength (dB rise over the recent past) per window. */
export function onsetStrength(levels: Float32Array): Float32Array {
  const strength = new Float32Array(levels.length);
  for (let index = 0; index < levels.length; index += 1) {
    const level = Math.max(FLOOR_DB, levels[index]!);
    let past = 0;
    let count = 0;
    for (let back = 1; back <= LOOKBACK && index - back >= 0; back += 1) {
      past += Math.max(FLOOR_DB, levels[index - back]!);
      count += 1;
    }
    strength[index] = count === 0 ? 0 : Math.max(0, level - past / count);
  }
  return strength;
}

/** Window indexes of beats in source time. */
export function pickBeats(strength: Float32Array, settings: BeatSettings): number[] {
  const minGap = Math.max(1, Math.round(settings.minGapSeconds / WINDOW_SECONDS));
  // Higher sensitivity lowers the bar: from 3x the local mean down to 1x.
  const factor = 3 - 2 * Math.min(1, Math.max(0, settings.sensitivity));
  const beats: number[] = [];
  for (let index = 0; index < strength.length; index += 1) {
    const value = strength[index]!;
    if (value < 3) continue; // under 3 dB of rise is not a hit, whatever the average says
    let sum = 0;
    let count = 0;
    for (
      let near = Math.max(0, index - LOCAL);
      near <= Math.min(strength.length - 1, index + LOCAL);
      near += 1
    ) {
      sum += strength[near]!;
      count += 1;
    }
    if (value < factor * (sum / count)) continue;
    const peak = value >= (strength[index - 1] ?? 0) && value > (strength[index + 1] ?? 0);
    if (!peak) continue;
    const last = beats[beats.length - 1];
    if (last === undefined || index - last >= minGap) beats.push(index);
    else if (value > strength[last]!) beats[beats.length - 1] = index; // keep the stronger of two close hits
  }
  return beats;
}

/**
 * Beat times of a media clip in absolute timeline seconds. Only the part of the source the clip
 * plays is examined. At most `limit` beats are returned (the earliest).
 */
export function detectClipBeats(
  channels: readonly Float32Array[],
  sampleRate: number,
  clip: { start: number; duration: number; inPoint: number; speed?: number | undefined },
  settings: BeatSettings,
  limit = MAX_MARKERS,
): number[] {
  const total = channels[0]?.length ?? 0;
  const span = sourceSpan({ duration: clip.duration, speed: clip.speed });
  const from = Math.min(total, Math.max(0, Math.round(clip.inPoint * sampleRate)));
  const to = Math.min(total, Math.round((clip.inPoint + span) * sampleRate));
  if (to <= from) return [];
  const speed = clip.speed && clip.speed > 0 ? clip.speed : 1;
  const levels = windowLevelsDb(channels, sampleRate, from, to);
  const times: number[] = [];
  for (const window of pickBeats(onsetStrength(levels), settings)) {
    const time = round3(clip.start + (window * WINDOW_SECONDS) / speed);
    if (time <= clip.start + clip.duration) times.push(time);
  }
  return times.slice(0, Math.max(0, limit));
}

/** Edits that drop a labelled marker on each beat: one batch per 20 beats, so more than 20 beats take several undo steps. */
export function beatOperations(times: readonly number[]): Array<{
  type: "batch";
  operations: Array<{ type: "add_marker"; time: number; label: string }>;
}> {
  const chunks: Array<{
    type: "batch";
    operations: Array<{ type: "add_marker"; time: number; label: string }>;
  }> = [];
  for (let index = 0; index < times.length; index += 20) {
    chunks.push({
      type: "batch",
      operations: times
        .slice(index, index + 20)
        .map((time, offset) => ({
          type: "add_marker" as const,
          time,
          label: `Beat ${index + offset + 1}`,
        })),
    });
  }
  return chunks;
}
