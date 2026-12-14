import { z } from "zod";
import type { EditorDocument, VideoClip } from "../editor";
import { AUDIO_RANGES } from "./audio";
import { COLOR_RANGES } from "./color";
import { fail, identifier, ranged, roundTime, type NumberRange } from "./common";
import {
  DEFAULT_BEZIER,
  DEFAULT_STEPS,
  EASING_NAMES,
  MAX_STEPS,
  easingFunction,
  type BezierPoints,
} from "./easing";
import { FILTER_RANGES } from "./filters";
import { VIDEO_EDITOR_MAX_DURATION } from "../limits";
import { TRANSFORM_RANGES } from "./transform";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream C2 owns this file: keyframes and easing.
//
// A keyframe track animates one numeric property of a clip. `t` is seconds from the
// clip start on the TIMELINE (not source time), so changing speed, trimming from the
// end or moving the clip never moves a keyframe; keyframes past the clip's end are kept
// but not used, and reappear if the clip is extended. Before the first keyframe the value
// is the first keyframe's, after the last it is the last one's. A keyframe's `easing`
// shapes the segment that STARTS at it (towards the next keyframe). Property names are
// dotted paths of the clip's own fields: see ANIMATABLE_PROPERTIES.

export const EASINGS = EASING_NAMES;
export type Easing = (typeof EASINGS)[number];
export const MAX_KEYFRAME_PROPERTIES = 32;
export const MAX_KEYFRAMES_PER_PROPERTY = 64;
export const KEYFRAME_VALUE_RANGE = [-1_000_000, 1_000_000] as const;
export const KEYFRAME_STEPS_RANGE = [1, MAX_STEPS] as const;

const bezierTuple = z.tuple([ranged([0, 1]), ranged([-2, 2]), ranged([0, 1]), ranged([-2, 2])]);

export const keyframeSchema = z
  .strictObject({
    t: z.number().min(0).max(VIDEO_EDITOR_MAX_DURATION),
    value: ranged(KEYFRAME_VALUE_RANGE),
    easing: z.enum(EASINGS).default("linear"),
    /** Control points x1,y1,x2,y2 when easing is "bezier". x values are 0..1. */
    bezier: bezierTuple.optional(),
    /** Step count when easing is "steps" (1..32, default 4). */
    steps: z.number().int().min(KEYFRAME_STEPS_RANGE[0]).max(KEYFRAME_STEPS_RANGE[1]).optional(),
  })
  .strict();
export type Keyframe = z.infer<typeof keyframeSchema>;

export const keyframePropertyName = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/);

export const keyframesSchema = z
  .record(keyframePropertyName, z.array(keyframeSchema).min(1).max(MAX_KEYFRAMES_PER_PROPERTY))
  .refine((value) => Object.keys(value).length <= MAX_KEYFRAME_PROPERTIES);
export type ClipKeyframes = z.infer<typeof keyframesSchema>;

export const keyframesVisualShape = { keyframes: keyframesSchema.optional() };

// ---------------------------------------------------------------------------------------
// The animatable properties. ONE list. Streams C1 and D add a property by appending an
// entry (or, when their range constant is already imported below, it appears here
// automatically). The render stage clamps every evaluated value to `range`, and
// set_keyframe rejects values outside it.

export interface AnimatableProperty {
  /** Dotted path into the clip, e.g. "transform.x". */
  path: string;
  label: string;
  group: "Transform" | "Appearance" | "Colour" | "Audio" | (string & {});
  range: NumberRange;
  /** Value when the clip does not store the field (the schema default). */
  neutral: number;
  /** Media clips only (needs a source with audio or pixels). */
  mediaOnly?: boolean;
  /** Decimal places to show in the panel. */
  precision?: number;
}

const TRANSFORM_LABELS: Record<string, string> = {
  x: "Position X",
  y: "Position Y",
  scale: "Scale",
  rotation: "Rotation",
  anchorX: "Anchor X",
  anchorY: "Anchor Y",
};
const TRANSFORM_NEUTRAL: Record<string, number> = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  anchorX: 0.5,
  anchorY: 0.5,
};
const COLOR_NEUTRAL_ONE = new Set(["gamma", "gain"]);
const COLOR_SCALARS = ["temperature", "tint", "exposure", "highlights", "shadows"] as const;

function titleCase(name: string): string {
  return name.replace(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase());
}

export const ANIMATABLE_PROPERTIES: AnimatableProperty[] = [
  {
    path: "opacity",
    label: "Opacity",
    group: "Appearance",
    range: [0, 1],
    neutral: 1,
    precision: 2,
  },
  ...Object.entries(TRANSFORM_RANGES).map(([name, range]) => ({
    path: `transform.${name}`,
    label: TRANSFORM_LABELS[name] ?? titleCase(name),
    group: "Transform",
    range: range as NumberRange,
    neutral: TRANSFORM_NEUTRAL[name] ?? 0,
    precision: name === "rotation" ? 1 : 2,
  })),
  ...Object.entries(FILTER_RANGES).map(([name, range]) => ({
    path: `filters.${name}`,
    label: titleCase(name),
    group: "Appearance",
    range: range as NumberRange,
    neutral: 0,
    precision: name === "hue" || name === "blur" ? 1 : 2,
  })),
  ...COLOR_SCALARS.filter((name) => name in COLOR_RANGES).map((name) => ({
    path: `color.${name}`,
    label: titleCase(name),
    group: "Colour",
    range: COLOR_RANGES[name] as NumberRange,
    neutral: COLOR_NEUTRAL_ONE.has(name) ? 1 : 0,
    precision: 2,
  })),
  {
    path: "volume",
    label: "Volume",
    group: "Audio",
    range: [0, 2],
    neutral: 1,
    mediaOnly: true,
    precision: 2,
  },
  {
    path: "audio.pan",
    label: "Pan",
    group: "Audio",
    range: AUDIO_RANGES.pan as NumberRange,
    neutral: 0,
    mediaOnly: true,
    precision: 2,
  },
];

export function animatableProperty(path: string): AnimatableProperty | undefined {
  return ANIMATABLE_PROPERTIES.find((property) => property.path === path);
}

export function clampToProperty(path: string, value: number): number {
  const property = animatableProperty(path);
  if (!property) return value;
  return Math.max(property.range[0], Math.min(property.range[1], value));
}

/** The clip's static (non-animated) value for a property. */
export function staticPropertyValue(clip: VideoClip, path: string): number {
  const property = animatableProperty(path);
  let cursor: unknown = clip;
  for (const part of path.split(".")) {
    if (cursor === null || typeof cursor !== "object") {
      cursor = undefined;
      break;
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }
  if (typeof cursor === "number" && Number.isFinite(cursor)) return cursor;
  return property?.neutral ?? 0;
}

// ---------------------------------------------------------------------------------------
// Evaluation (pure; shared by the render stage, the inspector and export).

/** Keyframes sorted by time (a copy). Stored tracks are already sorted. */
export function sortedKeyframes(frames: readonly Keyframe[]): Keyframe[] {
  return [...frames].sort((left, right) => left.t - right.t);
}

function segmentCurve(frame: Keyframe): (t: number) => number {
  return easingFunction(frame.easing, {
    bezier: (frame.bezier ?? DEFAULT_BEZIER) as BezierPoints,
    steps: frame.steps ?? DEFAULT_STEPS,
  });
}

/** Value of a keyframe track at `time` seconds from the clip start. Frames must be sorted. */
export function evaluateKeyframes(frames: readonly Keyframe[], time: number): number {
  const first = frames[0];
  if (!first) return 0;
  if (frames.length === 1 || time <= first.t) return first.value;
  const last = frames[frames.length - 1]!;
  if (time >= last.t) return last.value;
  let index = 0;
  while (index < frames.length - 2 && time >= frames[index + 1]!.t) index += 1;
  const from = frames[index]!;
  const to = frames[index + 1]!;
  const span = to.t - from.t;
  if (span <= 0) return to.value;
  const progress = segmentCurve(from)((time - from.t) / span);
  return from.value + (to.value - from.value) * progress;
}

/**
 * Value of an animatable property at `clipTime`: the keyframe track when the clip has one,
 * otherwise its static value. Clamped to the property's range.
 */
export function animatedPropertyValue(clip: VideoClip, path: string, clipTime: number): number {
  const frames = clip.keyframes?.[path];
  const raw =
    frames && frames.length > 0
      ? evaluateKeyframes(frames, clipTime)
      : staticPropertyValue(clip, path);
  return clampToProperty(path, raw);
}

/** True when the clip has at least one keyframe on the property. */
export function isAnimated(clip: VideoClip, path: string): boolean {
  return (clip.keyframes?.[path]?.length ?? 0) > 0;
}

const TIME_EPSILON = 0.0015;

/** Index of the keyframe at `t` (within about a frame fraction), or -1. */
export function keyframeIndexAt(frames: readonly Keyframe[], t: number): number {
  return frames.findIndex((frame) => Math.abs(frame.t - t) <= TIME_EPSILON);
}

// ---------------------------------------------------------------------------------------
// Split support: keeps animation continuous across the cut.

/**
 * Splits one track at `offset` seconds. The left piece keeps keyframes up to the cut and gets
 * a boundary keyframe holding the value at the cut; the right piece gets a boundary keyframe at
 * 0 (carrying the easing of the segment that was cut) and the later keyframes, re-timed.
 * Values are continuous at the cut. For a non-linear easing the curve inside the cut segment is
 * the same easing over the shorter interval, so its shape (not its end points) is compressed.
 */
export function splitKeyframeTrack(
  frames: readonly Keyframe[],
  offset: number,
): { left: Keyframe[]; right: Keyframe[] } {
  const sorted = sortedKeyframes(frames);
  const boundaryValue = evaluateKeyframes(sorted, offset);
  const leftKeep = sorted.filter((frame) => frame.t <= offset + TIME_EPSILON);
  const rightKeep = sorted.filter((frame) => frame.t >= offset - TIME_EPSILON);
  const left = leftKeep.map((frame) => ({ ...frame, t: Math.min(frame.t, offset) }));
  const hasAtCut = keyframeIndexAt(sorted, offset) >= 0;
  if (rightKeep.length > 0 && !hasAtCut) {
    left.push({ t: roundTime(offset), value: boundaryValue, easing: "linear" });
  }
  const right = rightKeep.map((frame) =>
    Object.assign({}, frame, {
      t: roundTime(Math.max(0, frame.t - offset)),
    }),
  );
  if (leftKeep.length > 0 && !hasAtCut) {
    const cut = leftKeep[leftKeep.length - 1]!;
    const boundary: Keyframe = { t: 0, value: boundaryValue, easing: cut.easing };
    if (cut.bezier) boundary.bezier = cut.bezier;
    if (cut.steps !== undefined) boundary.steps = cut.steps;
    right.unshift(boundary);
  }
  return {
    left: left.slice(0, MAX_KEYFRAMES_PER_PROPERTY),
    right: right.slice(0, MAX_KEYFRAMES_PER_PROPERTY),
  };
}

export function splitClipKeyframes(
  keyframes: ClipKeyframes | undefined,
  offset: number,
): { left: ClipKeyframes | undefined; right: ClipKeyframes | undefined } {
  if (!keyframes) return { left: undefined, right: undefined };
  const left: ClipKeyframes = {};
  const right: ClipKeyframes = {};
  for (const [property, frames] of Object.entries(keyframes)) {
    const split = splitKeyframeTrack(frames, offset);
    if (split.left.length > 0) left[property] = split.left;
    if (split.right.length > 0) right[property] = split.right;
  }
  return {
    left: Object.keys(left).length > 0 ? left : undefined,
    right: Object.keys(right).length > 0 ? right : undefined,
  };
}

// ---------------------------------------------------------------------------------------
// Operations.

function withKeyframes(clip: VideoClip, keyframes: ClipKeyframes | undefined): VideoClip {
  const { keyframes: _old, ...rest } = clip;
  void _old;
  return (
    keyframes && Object.keys(keyframes).length > 0 ? { ...rest, keyframes } : rest
  ) as VideoClip;
}

function replaceClip(document: EditorDocument, clip: VideoClip): EditorDocument {
  return {
    ...document,
    clips: document.clips.map((candidate) => (candidate.id === clip.id ? clip : candidate)),
  };
}

function clipFor(document: EditorDocument, clipId: string): VideoClip {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) fail("VIDEO_EDITOR_CLIP_NOT_FOUND");
  return clip;
}

function propertyFor(clip: VideoClip, path: string): AnimatableProperty {
  const property = animatableProperty(path);
  if (!property) fail("VIDEO_EDITOR_KEYFRAME_PROPERTY");
  if (property.mediaOnly && clip.kind !== "media") fail("VIDEO_EDITOR_KEYFRAME_PROPERTY");
  return property;
}

function checkTime(clip: VideoClip, t: number): number {
  const rounded = roundTime(t);
  if (!Number.isFinite(rounded) || rounded < 0 || rounded > clip.duration + 0.001)
    fail("VIDEO_EDITOR_KEYFRAME_TIME");
  return Math.min(rounded, clip.duration);
}

function checkValue(property: AnimatableProperty, value: number): number {
  if (!Number.isFinite(value) || value < property.range[0] || value > property.range[1])
    fail("VIDEO_EDITOR_KEYFRAME_VALUE");
  return value;
}

function easingFields(input: {
  easing?: Easing | undefined;
  bezier?: BezierPoints | undefined;
  steps?: number | undefined;
}): Pick<Keyframe, "easing" | "bezier" | "steps"> | null {
  if (input.easing === undefined && input.bezier === undefined && input.steps === undefined)
    return null;
  const easing = input.easing ?? (input.bezier ? "bezier" : input.steps ? "steps" : "linear");
  const fields: Pick<Keyframe, "easing" | "bezier" | "steps"> = { easing };
  if (easing === "bezier" && input.bezier) fields.bezier = [...input.bezier] as Keyframe["bezier"];
  if (easing === "steps" && input.steps !== undefined) fields.steps = input.steps;
  return fields;
}

const bezierInput = bezierTuple.optional();
const stepsInput = z
  .number()
  .int()
  .min(KEYFRAME_STEPS_RANGE[0])
  .max(KEYFRAME_STEPS_RANGE[1])
  .optional();
const keyframeTime = z.number().min(0).max(VIDEO_EDITOR_MAX_DURATION);

const setKeyframe = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_keyframe"),
      clipId: identifier,
      property: keyframePropertyName,
      t: keyframeTime,
      value: ranged(KEYFRAME_VALUE_RANGE),
      easing: z.enum(EASINGS).optional(),
      bezier: bezierInput,
      steps: stepsInput,
    })
    .strict(),
  (document, operation) => {
    const clip = clipFor(document, operation.clipId);
    const property = propertyFor(clip, operation.property);
    const t = checkTime(clip, operation.t);
    const value = checkValue(property, operation.value);
    const tracks: ClipKeyframes = { ...clip.keyframes };
    const frames = sortedKeyframes(tracks[operation.property] ?? []);
    const existing = keyframeIndexAt(frames, t);
    const fields = easingFields(operation);
    if (existing >= 0) {
      const current = frames[existing]!;
      const next: Keyframe = { ...current, t: current.t, value, ...fields };
      if (fields) {
        if (fields.easing !== "bezier") delete next.bezier;
        if (fields.easing !== "steps") delete next.steps;
      }
      if (
        next.value === current.value &&
        next.easing === current.easing &&
        JSON.stringify(next.bezier) === JSON.stringify(current.bezier) &&
        next.steps === current.steps
      )
        return null;
      frames[existing] = next;
    } else {
      if (frames.length >= MAX_KEYFRAMES_PER_PROPERTY) fail("VIDEO_EDITOR_KEYFRAME_LIMIT");
      if (!tracks[operation.property] && Object.keys(tracks).length >= MAX_KEYFRAME_PROPERTIES)
        fail("VIDEO_EDITOR_KEYFRAME_LIMIT");
      frames.push({ t, value, easing: "linear", ...fields });
    }
    tracks[operation.property] = sortedKeyframes(frames);
    return {
      document: replaceClip(document, withKeyframes(clip, tracks)),
      label: `Keyframe ${property.label}`,
    };
  },
);

const removeKeyframe = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("remove_keyframe"),
      clipId: identifier,
      property: keyframePropertyName,
      t: keyframeTime,
    })
    .strict(),
  (document, operation) => {
    const clip = clipFor(document, operation.clipId);
    const frames = clip.keyframes?.[operation.property];
    if (!frames) fail("VIDEO_EDITOR_KEYFRAME_NOT_FOUND");
    const index = keyframeIndexAt(frames, operation.t);
    if (index < 0) fail("VIDEO_EDITOR_KEYFRAME_NOT_FOUND");
    const tracks: ClipKeyframes = { ...clip.keyframes };
    const next = frames.filter((_, position) => position !== index);
    if (next.length === 0) delete tracks[operation.property];
    else tracks[operation.property] = next;
    return {
      document: replaceClip(document, withKeyframes(clip, tracks)),
      label: `Remove keyframe`,
    };
  },
);

const moveKeyframe = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("move_keyframe"),
      clipId: identifier,
      property: keyframePropertyName,
      /** Current time of the keyframe. */
      from: keyframeTime,
      /** New time. Another keyframe may not already sit there. */
      to: keyframeTime,
      /** Optional new value, applied together with the move. */
      value: ranged(KEYFRAME_VALUE_RANGE).optional(),
    })
    .strict(),
  (document, operation) => {
    const clip = clipFor(document, operation.clipId);
    const property = propertyFor(clip, operation.property);
    const frames = sortedKeyframes(clip.keyframes?.[operation.property] ?? []);
    const index = keyframeIndexAt(frames, operation.from);
    if (index < 0) fail("VIDEO_EDITOR_KEYFRAME_NOT_FOUND");
    const to = checkTime(clip, operation.to);
    const value =
      operation.value === undefined ? frames[index]!.value : checkValue(property, operation.value);
    const clash = keyframeIndexAt(frames, to);
    if (clash >= 0 && clash !== index) fail("VIDEO_EDITOR_KEYFRAME_ORDER");
    const current = frames[index]!;
    if (Math.abs(current.t - to) <= 1e-9 && value === current.value) return null;
    frames[index] = { ...current, t: to, value };
    const tracks: ClipKeyframes = {
      ...clip.keyframes,
      [operation.property]: sortedKeyframes(frames),
    };
    return {
      document: replaceClip(document, withKeyframes(clip, tracks)),
      label: `Move keyframe`,
    };
  },
);

const setClipKeyframes = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("set_clip_keyframes"),
      clipId: identifier,
      /** The complete keyframe map for the clip. null or {} removes all animation. */
      keyframes: keyframesSchema.nullable(),
    })
    .strict(),
  (document, operation) => {
    const clip = clipFor(document, operation.clipId);
    const next: ClipKeyframes = {};
    for (const [path, frames] of Object.entries(operation.keyframes ?? {})) {
      const property = propertyFor(clip, path);
      const checked = sortedKeyframes(frames).map((frame) =>
        Object.assign({}, frame, {
          t: checkTime(clip, frame.t),
          value: checkValue(property, frame.value),
        }),
      );
      next[path] = checked;
    }
    if (Object.keys(next).length > MAX_KEYFRAME_PROPERTIES) fail("VIDEO_EDITOR_KEYFRAME_LIMIT");
    if (JSON.stringify(clip.keyframes ?? {}) === JSON.stringify(next)) return null;
    return {
      document: replaceClip(document, withKeyframes(clip, next)),
      label: Object.keys(next).length === 0 ? "Clear animation" : "Set keyframes",
    };
  },
);

export const keyframesFeature = {
  id: "keyframes",
  title: "Keyframes and easing",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [setKeyframe, removeKeyframe, moveKeyframe, setClipKeyframes] as const,
  validators: [
    (document) => {
      for (const clip of document.clips) {
        for (const frames of Object.values(clip.keyframes ?? {})) {
          for (let index = 1; index < frames.length; index += 1) {
            if (frames[index]!.t <= frames[index - 1]!.t) fail("VIDEO_EDITOR_KEYFRAME_ORDER");
          }
        }
      }
    },
  ],
  hooks: {
    splitClip({ left, right, offset }) {
      if (!left.keyframes) return { left, right };
      const split = splitClipKeyframes(left.keyframes, offset);
      return { left: withKeyframes(left, split.left), right: withKeyframes(right, split.right) };
    },
  },
  capabilities: {
    enums: {
      easings: EASINGS,
      animatableProperties: ANIMATABLE_PROPERTIES.map((property) => property.path),
    },
    ranges: {
      "keyframe.time": [0, VIDEO_EDITOR_MAX_DURATION],
      "keyframe.value": KEYFRAME_VALUE_RANGE,
      "keyframe.steps": KEYFRAME_STEPS_RANGE,
      ...Object.fromEntries(
        ANIMATABLE_PROPERTIES.map((property) => [`animate.${property.path}`, property.range]),
      ),
    },
  },
  agentNotes: [
    "set_keyframe {clipId, property, t, value, easing?, bezier?, steps?} adds or updates one keyframe; t is seconds from the clip start on the timeline (0..clip duration) and survives speed changes. The easing shapes the segment that starts at that keyframe. remove_keyframe {clipId, property, t}, move_keyframe {clipId, property, from, to, value?} and set_clip_keyframes {clipId, keyframes|null} (replaces the whole map, null clears) complete the set.",
    "Animatable properties and their value ranges are listed in get_video_capabilities (enums.animatableProperties, ranges 'animate.<property>'): opacity, transform.*, filters.*, colour scalars, volume, audio.pan. A property with keyframes ignores the clip's static value; before the first keyframe it holds the first value, after the last the last value. Easings: enums.easings (bezier takes bezier=[x1,y1,x2,y2], steps takes steps=1..32). A split keeps animation continuous by adding boundary keyframes.",
  ],
} satisfies EditorFeature;
