// Piecewise-linear automation curves in timeline seconds. Pure: no AudioContext here, so
// fades and ducking can be tested as numbers and then scheduled onto any AudioParam.

import type { DomAudioParam } from "../dom";

export interface CurvePoint {
  /** Timeline seconds. */
  time: number;
  value: number;
}
/** Points sorted by time. Before the first point the value is the first value, after the last the last. */
export type Curve = readonly CurvePoint[];

/** Maps timeline seconds onto an AudioContext clock: `context` is the context time at `timeline`. */
export interface TimelineAnchor {
  timeline: number;
  context: number;
}

export const IDENTITY_ANCHOR: TimelineAnchor = { timeline: 0, context: 0 };

export function contextTime(anchor: TimelineAnchor, timeline: number): number {
  return anchor.context + (timeline - anchor.timeline);
}

export function curveValueAt(curve: Curve, time: number): number {
  if (curve.length === 0) return 1;
  let result = curve[0]!.value;
  for (let index = 0; index < curve.length; index += 1) {
    const point = curve[index]!;
    if (time < point.time) {
      const previous = curve[index - 1];
      if (!previous) return point.value;
      const span = point.time - previous.time;
      return span <= 1e-9
        ? previous.value
        : previous.value + ((point.value - previous.value) * (time - previous.time)) / span;
    }
    result = point.value;
  }
  return result;
}

/** The curve from `from` onward: first point is the interpolated value at `from`. */
export function sliceCurve(curve: Curve, from: number): Curve {
  if (curve.length === 0) return curve;
  const out: CurvePoint[] = [{ time: from, value: curveValueAt(curve, from) }];
  for (const point of curve) {
    if (point.time > from + 1e-9) out.push(point);
  }
  return out;
}

/**
 * Writes the curve onto `param` against the context clock, starting at the anchor (so a
 * playback that begins mid-clip starts mid-fade). Two points at one time make a step.
 */
export function scheduleCurve(param: DomAudioParam, curve: Curve, anchor: TimelineAnchor): void {
  const points = sliceCurve(curve, anchor.timeline);
  const first = points[0];
  if (!first) return;
  param.cancelScheduledValues(contextTime(anchor, first.time));
  param.setValueAtTime(first.value, contextTime(anchor, first.time));
  let previous = first;
  for (const point of points.slice(1)) {
    const at = contextTime(anchor, point.time);
    if (point.time - previous.time <= 1e-9) param.setValueAtTime(point.value, at);
    else param.linearRampToValueAtTime(point.value, at);
    previous = point;
  }
}

/**
 * Linear fade curve for a clip on the timeline. Returns null when neither fade is set.
 * `fadeIn` and `fadeOut` must already be limited to the clip (see `effectiveFades`).
 */
export function fadeCurve(input: {
  start: number;
  duration: number;
  fadeIn: number;
  fadeOut: number;
}): Curve | null {
  const { start, duration, fadeIn, fadeOut } = input;
  if (!(fadeIn > 0) && !(fadeOut > 0)) return null;
  const end = start + duration;
  const points: CurvePoint[] = [];
  if (fadeIn > 0) points.push({ time: start, value: 0 }, { time: start + fadeIn, value: 1 });
  else points.push({ time: start, value: 1 });
  if (fadeOut > 0) points.push({ time: end - fadeOut, value: 1 }, { time: end, value: 0 });
  else points.push({ time: end, value: 1 });
  // Drop a duplicated middle point when the two fades meet exactly.
  return points.filter(
    (point, index) =>
      index === 0 ||
      !(
        Math.abs(point.time - points[index - 1]!.time) <= 1e-9 &&
        point.value === points[index - 1]!.value
      ),
  );
}

export interface Interval {
  start: number;
  end: number;
}

/** Sorts and merges intervals whose gap is at most `gap` seconds. */
export function mergeIntervals(intervals: readonly Interval[], gap = 0): Interval[] {
  const sorted = intervals
    .filter((interval) => interval.end > interval.start)
    .map((interval) => Object.assign({}, interval))
    .sort((left, right) => left.start - right.start);
  const merged: Interval[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.start - last.end <= gap + 1e-9)
      last.end = Math.max(last.end, interval.end);
    else merged.push(interval);
  }
  return merged;
}

/**
 * Gain curve that dips to `1 - amount` while a voice is present. The dip finishes `attack`
 * seconds after it starts, lands exactly when the voice begins (the timeline is known, so
 * the music can move early) and releases after the voice ends. Voice intervals closer
 * together than attack + release are bridged so the music does not pump between phrases.
 */
export function duckCurve(input: {
  voices: readonly Interval[];
  amount: number;
  attack: number;
  release: number;
  /** Nothing is audible before this (the ducked clip's start): the dip never begins earlier. */
  notBefore?: number;
}): Curve | null {
  const { amount, attack, release } = input;
  const notBefore = input.notBefore ?? Number.NEGATIVE_INFINITY;
  if (!(amount > 0)) return null;
  const voices = mergeIntervals(input.voices, attack + release);
  if (voices.length === 0) return null;
  const floor = 1 - amount;
  const points: CurvePoint[] = [];
  for (const voice of voices) {
    if (voice.start <= notBefore + 1e-9) {
      // The voice is already talking when this clip starts: start fully ducked.
      points.push({ time: notBefore, value: floor });
    } else {
      points.push({ time: Math.max(voice.start - attack, notBefore), value: 1 });
      points.push({ time: voice.start, value: floor });
    }
    points.push({ time: voice.end, value: floor });
    points.push({ time: voice.end + release, value: 1 });
  }
  return points;
}
