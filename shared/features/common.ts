import { z } from "zod";
import { VIDEO_EDITOR_MAX_DURATION } from "../limits";

// Primitives shared by editor.ts and every feature fragment. Runtime-only; no
// imports from editor.ts so there is no module cycle.

export type NumberRange = readonly [min: number, max: number];

export const identifier = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
export const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const durationNumber = z.number().min(0).max(VIDEO_EDITOR_MAX_DURATION);
export const positiveDuration = z.number().min(0.02).max(VIDEO_EDITOR_MAX_DURATION);

/** A finite number bounded by a documented range. Ranges are also published by capabilities. */
export function ranged(range: NumberRange) {
  return z.number().min(range[0]).max(range[1]);
}

/** Ranged number with a neutral default so partial stored objects stay valid. */
export function rangedDefault(range: NumberRange, value: number) {
  return ranged(range).default(value);
}

/** Fields every overlay clip (title, shape, adjustment) shares. They have no source media. */
export const overlayClipBase = {
  id: identifier,
  trackId: identifier,
  start: durationNumber,
  duration: positiveDuration,
  inPoint: z.literal(0),
  opacity: z.number().min(0).max(1),
  volume: z.literal(0),
  muted: z.literal(true),
};

export function fail(code: string): never {
  throw new Error(code);
}

export function roundTime(value: number): number {
  return Math.round(value * 1000) / 1000;
}
