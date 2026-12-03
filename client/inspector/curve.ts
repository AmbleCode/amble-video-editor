import { ease } from "../../shared/features/easing";
import {
  evaluateKeyframes,
  type AnimatableProperty,
  type Keyframe,
} from "../../shared/features/keyframes";
import type { DomCanvasContext } from "../dom";

// Pure geometry and drawing for the Animate tab's curve views (stream C2). No React, no
// DOM: tested with a fake canvas context.

export interface CurveColors {
  background: string;
  grid: string;
  line: string;
  point: string;
  pointSelected: string;
  playhead: string;
  text: string;
}

export interface CurveBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function curveBox(width: number, height: number, pad = 10): CurveBox {
  return {
    left: pad,
    top: pad,
    width: Math.max(1, width - pad * 2),
    height: Math.max(1, height - pad * 2),
  };
}

export interface ValueWindow {
  min: number;
  max: number;
}

/** The vertical value window: the data plus a margin, never narrower than a sliver of the range. */
export function valueWindow(
  frames: readonly Keyframe[],
  property: Pick<AnimatableProperty, "range">,
  samples: readonly number[],
): ValueWindow {
  const values = [...frames.map((frame) => frame.value), ...samples];
  let min = Math.min(...values);
  let max = Math.max(...values);
  const rangeSpan = property.range[1] - property.range[0];
  const minimum = rangeSpan * 0.05;
  if (max - min < minimum) {
    const middle = (max + min) / 2;
    min = middle - minimum / 2;
    max = middle + minimum / 2;
  }
  const margin = (max - min) * 0.15;
  return { min: min - margin, max: max + margin };
}

export function timeToX(box: CurveBox, duration: number, t: number): number {
  return box.left + (duration > 0 ? (t / duration) * box.width : 0);
}
export function xToTime(box: CurveBox, duration: number, x: number): number {
  const fraction = box.width > 0 ? (x - box.left) / box.width : 0;
  return Math.max(0, Math.min(duration, fraction * duration));
}
export function valueToY(box: CurveBox, window: ValueWindow, value: number): number {
  const span = window.max - window.min || 1;
  return box.top + box.height - ((value - window.min) / span) * box.height;
}
export function yToValue(box: CurveBox, window: ValueWindow, y: number): number {
  const span = window.max - window.min || 1;
  return window.min + ((box.top + box.height - y) / box.height) * span;
}

/** Index of the keyframe whose point is within `radius` pixels of (x, y), or -1. */
export function hitKeyframe(
  frames: readonly Keyframe[],
  box: CurveBox,
  window: ValueWindow,
  duration: number,
  x: number,
  y: number,
  radius = 9,
): number {
  let best = -1;
  let bestDistance = radius;
  frames.forEach((frame, index) => {
    const distance = Math.hypot(
      timeToX(box, duration, frame.t) - x,
      valueToY(box, window, frame.value) - y,
    );
    if (distance <= bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

export function sampleCurve(frames: readonly Keyframe[], duration: number, count = 96): number[] {
  const out: number[] = [];
  for (let index = 0; index <= count; index += 1) {
    out.push(evaluateKeyframes(frames, (duration * index) / count));
  }
  return out;
}

export interface ValueCurveInput {
  width: number;
  height: number;
  frames: readonly Keyframe[];
  property: Pick<AnimatableProperty, "range">;
  duration: number;
  /** Playhead relative to the clip start, or null when outside the clip. */
  playheadT: number | null;
  selected: number;
  colors: CurveColors;
  /** A keyframe being dragged: replaces its stored time and value while drawing. */
  drag?: { index: number; t: number; value: number } | null;
}

/** The frames as drawn: the dragged one moved, still in time order. */
export function framesWithDrag(
  frames: readonly Keyframe[],
  drag: { index: number; t: number; value: number } | null | undefined,
): Keyframe[] {
  if (!drag) return [...frames];
  const moved = frames.map((frame, index) =>
    index === drag.index ? { ...frame, t: drag.t, value: drag.value } : frame,
  );
  return moved.sort((left, right) => left.t - right.t);
}

export function drawValueCurve(ctx: DomCanvasContext, input: ValueCurveInput): ValueWindow {
  const { width, height, colors } = input;
  const frames = framesWithDrag(input.frames, input.drag);
  const box = curveBox(width, height);
  const samples = sampleCurve(frames, input.duration);
  const window = valueWindow(frames, input.property, samples);
  ctx.save();
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  for (let line = 0; line <= 4; line += 1) {
    const y = box.top + (box.height * line) / 4;
    ctx.beginPath();
    ctx.moveTo(box.left, y);
    ctx.lineTo(box.left + box.width, y);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.strokeStyle = colors.line;
  ctx.lineWidth = 2;
  samples.forEach((value, index) => {
    const x = box.left + (box.width * index) / (samples.length - 1);
    const y = valueToY(box, window, value);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  if (input.playheadT !== null) {
    const x = timeToX(box, input.duration, Math.max(0, Math.min(input.duration, input.playheadT)));
    ctx.strokeStyle = colors.playhead;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, box.top);
    ctx.lineTo(x, box.top + box.height);
    ctx.stroke();
  }
  frames.forEach((frame, index) => {
    const x = timeToX(box, input.duration, frame.t);
    const y = valueToY(box, window, frame.value);
    const isSelected = input.drag
      ? index === frames.findIndex((candidate) => candidate.t === input.drag!.t)
      : index === input.selected;
    const size = isSelected ? 6 : 5;
    ctx.fillStyle = isSelected ? colors.pointSelected : colors.point;
    ctx.beginPath();
    ctx.moveTo(x, y - size);
    ctx.lineTo(x + size, y);
    ctx.lineTo(x, y + size);
    ctx.lineTo(x - size, y);
    ctx.closePath();
    ctx.fill();
  });
  ctx.restore();
  return window;
}

export interface EasingCurveInput {
  width: number;
  height: number;
  easing: string;
  bezier?: readonly [number, number, number, number] | undefined;
  steps?: number | undefined;
  colors: CurveColors;
}

/** The shape of one easing between two keyframes, y up. Overshoot (back, elastic) is visible. */
export function drawEasingCurve(ctx: DomCanvasContext, input: EasingCurveInput): void {
  const { width, height, colors } = input;
  const box = curveBox(width, height, 12);
  const samples: number[] = [];
  for (let index = 0; index <= 64; index += 1) {
    samples.push(ease(input.easing, index / 64, { bezier: input.bezier, steps: input.steps }));
  }
  const low = Math.min(0, ...samples);
  const high = Math.max(1, ...samples);
  const toY = (value: number) =>
    box.top + box.height - ((value - low) / (high - low || 1)) * box.height;
  ctx.save();
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  for (const value of [0, 1]) {
    ctx.beginPath();
    ctx.moveTo(box.left, toY(value));
    ctx.lineTo(box.left + box.width, toY(value));
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.strokeStyle = colors.line;
  ctx.lineWidth = 2;
  samples.forEach((value, index) => {
    const x = box.left + (box.width * index) / 64;
    if (index === 0) ctx.moveTo(x, toY(value));
    else ctx.lineTo(x, toY(value));
  });
  ctx.stroke();
  if (input.easing === "bezier" && input.bezier) {
    const [x1, y1, x2, y2] = input.bezier;
    ctx.strokeStyle = colors.grid;
    ctx.beginPath();
    ctx.moveTo(box.left, toY(0));
    ctx.lineTo(box.left + x1 * box.width, toY(y1));
    ctx.moveTo(box.left + box.width, toY(1));
    ctx.lineTo(box.left + x2 * box.width, toY(y2));
    ctx.stroke();
    ctx.fillStyle = colors.pointSelected;
    for (const [x, y] of [
      [x1, y1],
      [x2, y2],
    ] as const) {
      ctx.beginPath();
      ctx.arc(box.left + x * box.width, toY(y), 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}
