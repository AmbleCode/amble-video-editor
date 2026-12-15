import { z } from "zod";
import type { EditorDocument, VideoClip } from "../editor";
import { fail, identifier, rangedDefault, roundTime, type NumberRange } from "./common";
import { ease } from "./easing";
import { EASINGS } from "./keyframes";
import { sourceHandleAfter } from "./speed";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Stream C2 owns this file: clip transitions.
//
// MODEL (least core change: clips never overlap, no overlap rule is relaxed)
// ------------------------------------------------------------------------
// A transition belongs to ONE clip edge. `transition.in` runs over the clip's first
// `duration` seconds, `transition.out` over its last `duration` seconds.
//
// * Against black (or whatever is on the tracks below): `in` / `out` on a clip with no
//   neighbour. The clip fades, wipes, slides, ... in or out over its own length.
// * Between two clips (a cut): the transition is stored on the INCOMING clip B as
//   `transition.in`. When the clip before it on the same track ends where B starts (within
//   CUT_TOLERANCE), the engine keeps drawing that outgoing clip A for `duration` seconds
//   PAST its end, using spare source after A's out point (A's "handle"). So the transition
//   consumes A's handle and starts at the cut: it spans [cut, cut + duration). A is never
//   longer on the timeline and the track keeps butt-joined clips. Reversed clips use the
//   handle before their in-point instead. Images and title/shape clips have no source limit.
// * add_transition / update_transition reject an `in` transition whose duration needs more
//   handle than A has (VIDEO_EDITOR_TRANSITION_HANDLE). If A is trimmed or moved later the
//   renderer holds A's last available frame rather than failing.
//
// Transitions are timeline-relative like keyframes: speed changes do not stretch them.

export const TRANSITION_TYPES = [
  "fade",
  "dissolve",
  "wipe-left",
  "wipe-right",
  "wipe-up",
  "wipe-down",
  "slide-left",
  "slide-right",
  "slide-up",
  "slide-down",
  "zoom-in",
  "zoom-out",
  "push-left",
  "push-right",
  "push-up",
  "push-down",
  "iris",
  "dip-black",
  "dip-white",
] as const;
export type TransitionType = (typeof TRANSITION_TYPES)[number];
export const TRANSITION_DURATION_RANGE = [0.05, 10] as const satisfies NumberRange;
export const TRANSITION_EDGES = ["in", "out"] as const;
export type TransitionEdge = (typeof TRANSITION_EDGES)[number];
export const DEFAULT_TRANSITION_DURATION = 0.5;
/** Two clips form a cut when one ends within this many seconds of the other's start. */
export const CUT_TOLERANCE = 0.011;

export const TRANSITION_LABELS: Record<TransitionType, string> = {
  fade: "Crossfade",
  dissolve: "Dissolve",
  "wipe-left": "Wipe left",
  "wipe-right": "Wipe right",
  "wipe-up": "Wipe up",
  "wipe-down": "Wipe down",
  "slide-left": "Slide left",
  "slide-right": "Slide right",
  "slide-up": "Slide up",
  "slide-down": "Slide down",
  "zoom-in": "Zoom in",
  "zoom-out": "Zoom out",
  "push-left": "Push left",
  "push-right": "Push right",
  "push-up": "Push up",
  "push-down": "Push down",
  iris: "Iris",
  "dip-black": "Dip to black",
  "dip-white": "Dip to white",
};

export const transitionSpecSchema = z
  .strictObject({
    type: z.enum(TRANSITION_TYPES),
    duration: rangedDefault(TRANSITION_DURATION_RANGE, 0.5),
    easing: z.enum(EASINGS).default("ease-in-out"),
  })
  .strict();
export type TransitionSpec = z.infer<typeof transitionSpecSchema>;

export const transitionSchema = z
  .strictObject({
    in: transitionSpecSchema.optional(),
    out: transitionSpecSchema.optional(),
  })
  .strict();
export type ClipTransition = z.infer<typeof transitionSchema>;

export const transitionVisualShape = { transition: transitionSchema.optional() };

// ---------------------------------------------------------------------------------------
// Pose: what a transition does to a clip layer at a given progress. Pure; the render stage
// applies it to the frame plan and the Transitions panel uses it for its previews.

export type Reveal =
  /** Only this rectangle (fractions of the layer) stays visible. */
  | { kind: "rect"; x0: number; x1: number; y0: number; y1: number }
  /** A centred circle; `radius` is a fraction of half the layer diagonal. */
  | { kind: "circle"; radius: number }
  /** A fixed pseudo-random dither; `amount` is the visible fraction of cells. */
  | { kind: "dither"; amount: number };

export interface TransitionPose {
  alpha: number;
  /** Shift as a fraction of the canvas width / height. */
  offsetX: number;
  offsetY: number;
  scale: number;
  tint: { color: "#000000" | "#ffffff"; amount: number } | null;
  reveal: Reveal | null;
}

export type TransitionPhase = "in" | "out";
/** "cross": the layer is the outgoing tail of a cut (something covers it); "edge": against black. */
export type TransitionMode = "edge" | "cross";

const clamp01 = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value);
const neutralPose = (): TransitionPose => ({
  alpha: 1,
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  tint: null,
  reveal: null,
});

const DIRECTIONS: Record<string, readonly [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

function splitType(type: string): [string, string] {
  const dash = type.indexOf("-");
  return dash < 0 ? [type, ""] : [type.slice(0, dash), type.slice(dash + 1)];
}

interface PoseContext {
  p: number;
  entering: boolean;
  cross: boolean;
  direction: string;
  dx: number;
  dy: number;
}

function fadePose(pose: TransitionPose, { p, entering, cross }: PoseContext) {
  if (entering) pose.alpha = p;
  else if (!cross) pose.alpha = 1 - p;
}

function dissolvePose(pose: TransitionPose, { p, entering, cross }: PoseContext) {
  if (entering) pose.reveal = { kind: "dither", amount: p };
  else if (!cross) pose.reveal = { kind: "dither", amount: 1 - p };
}

function wipePose(pose: TransitionPose, { p, entering, cross, dx, dy }: PoseContext) {
  if (!entering && cross) return;
  const rect = { kind: "rect" as const, x0: 0, x1: 1, y0: 0, y1: 1 };
  if (entering) {
    if (dx < 0) rect.x0 = 1 - p;
    else if (dx > 0) rect.x1 = p;
    if (dy < 0) rect.y0 = 1 - p;
    else if (dy > 0) rect.y1 = p;
  } else {
    if (dx < 0) rect.x1 = 1 - p;
    else if (dx > 0) rect.x0 = p;
    if (dy < 0) rect.y1 = 1 - p;
    else if (dy > 0) rect.y0 = p;
  }
  pose.reveal = rect;
}

// A slide only moves the layer that is entering or leaving against black; a push also moves
// the outgoing tail so the two travel together.
function slidePose(skipCoveredTail: boolean) {
  return (pose: TransitionPose, { p, entering, cross, dx, dy }: PoseContext) => {
    if (!entering && cross && skipCoveredTail) return;
    const travel = entering ? 1 - p : p;
    const sign = entering ? -1 : 1;
    pose.offsetX = sign * dx * travel + 0; // + 0 turns -0 into 0
    pose.offsetY = sign * dy * travel + 0;
  };
}

function zoomPose(pose: TransitionPose, { p, entering, cross, direction }: PoseContext) {
  if (entering) {
    pose.alpha = p;
    pose.scale = direction === "in" ? 0.3 + 0.7 * p : 1.7 - 0.7 * p;
  } else if (!cross) {
    pose.alpha = 1 - p;
    pose.scale = direction === "in" ? 1 + 0.7 * p : 1 - 0.7 * p;
  }
}

function irisPose(pose: TransitionPose, { p, entering, cross }: PoseContext) {
  if (entering) pose.reveal = { kind: "circle", radius: p };
  else if (!cross) pose.reveal = { kind: "circle", radius: 1 - p };
}

function dipPose(pose: TransitionPose, { p, entering, cross, direction }: PoseContext) {
  const color = direction === "white" ? "#ffffff" : "#000000";
  if (entering) {
    if (cross) {
      // First half: the incoming clip stays hidden while the tail tints to the colour.
      if (p < 0.5) pose.alpha = 0;
      else pose.tint = { color, amount: clamp01(1 - (p - 0.5) * 2) };
    } else {
      pose.alpha = p;
      pose.tint = { color, amount: 1 - p };
    }
  } else if (cross) {
    pose.tint = { color, amount: clamp01(p * 2) };
  } else {
    pose.tint = { color, amount: clamp01(p * 2) };
    pose.alpha = p <= 0.5 ? 1 : clamp01(2 * (1 - p));
  }
}

const POSE_BY_FAMILY: Record<string, (pose: TransitionPose, context: PoseContext) => void> = {
  fade: fadePose,
  dissolve: dissolvePose,
  wipe: wipePose,
  slide: slidePose(true),
  push: slidePose(false),
  zoom: zoomPose,
  iris: irisPose,
  dip: dipPose,
};

/**
 * The pose of a layer. `progress` is eased 0..1: for "in" 0 is hidden and 1 settled; for "out"
 * 0 is settled and 1 gone. For a cross out-phase (the tail under an incoming clip) only the
 * types that move or tint the outgoing clip change anything; the rest leave it untouched
 * because the incoming clip covers it.
 */
export function transitionPose(
  type: TransitionType,
  phase: TransitionPhase,
  progress: number,
  mode: TransitionMode = "edge",
): TransitionPose {
  const p = clamp01(progress);
  const pose = neutralPose();
  const [family, direction] = splitType(type);
  const [dx, dy] = DIRECTIONS[direction] ?? [0, 0];
  POSE_BY_FAMILY[family]?.(pose, {
    p,
    entering: phase === "in",
    cross: mode === "cross",
    direction,
    dx,
    dy,
  });
  return pose;
}

/**
 * Overlay clips (titles, shapes) have no pixels to mask or move through the media path, so
 * every transition reduces to one opacity multiplier for them.
 */
export function overlayAlphaForPose(pose: TransitionPose): number {
  let alpha = pose.alpha;
  const reveal = pose.reveal;
  if (reveal?.kind === "rect") alpha *= clamp01((reveal.x1 - reveal.x0) * (reveal.y1 - reveal.y0));
  else if (reveal?.kind === "circle") alpha *= clamp01(reveal.radius);
  else if (reveal?.kind === "dither") alpha *= clamp01(reveal.amount);
  const shift = Math.hypot(pose.offsetX, pose.offsetY);
  alpha *= clamp01(1 - shift);
  if (pose.scale !== 1) alpha *= clamp01(1 - Math.abs(pose.scale - 1));
  if (pose.tint) alpha *= clamp01(1 - pose.tint.amount * 0.5);
  return clamp01(alpha);
}

// ---------------------------------------------------------------------------------------
// Timing and cuts.

type ClipTiming = Pick<VideoClip, "duration"> & { transition?: ClipTransition | undefined };

/** Duration of an edge, clamped to the clip's own length. 0 when the edge has no transition. */
export function edgeDuration(clip: ClipTiming, edge: TransitionEdge): number {
  const spec = clip.transition?.[edge];
  if (!spec) return 0;
  return Math.max(0, Math.min(spec.duration, clip.duration));
}

export interface ActiveTransition {
  edge: TransitionEdge;
  spec: TransitionSpec;
  /** Eased progress 0..1 (see transitionPose for what 0 and 1 mean per phase). */
  progress: number;
}

/** The transition acting on the clip at `clipTime`, or null. `in` wins where the two overlap. */
export function activeTransition(clip: ClipTiming, clipTime: number): ActiveTransition | null {
  const inSpec = clip.transition?.in;
  const inDuration = edgeDuration(clip, "in");
  if (inSpec && inDuration > 0 && clipTime < inDuration) {
    return { edge: "in", spec: inSpec, progress: ease(inSpec.easing, clipTime / inDuration) };
  }
  const outSpec = clip.transition?.out;
  const outDuration = edgeDuration(clip, "out");
  if (outSpec && outDuration > 0 && clipTime > clip.duration - outDuration) {
    return {
      edge: "out",
      spec: outSpec,
      progress: ease(outSpec.easing, (clipTime - (clip.duration - outDuration)) / outDuration),
    };
  }
  return null;
}

/** Clips that can take part in a transition: they have pixels. */
export function isVisualClip(document: EditorDocument, clip: VideoClip): boolean {
  if (clip.kind === "adjustment") return false;
  if (clip.kind !== "media") return true;
  const asset = document.assets.find((candidate) => candidate.id === clip.assetId);
  return asset ? asset.kind !== "audio" : false;
}

/** The clip that ends where `clip` starts on the same track, if any. */
export function cutPredecessor(document: EditorDocument, clip: VideoClip): VideoClip | undefined {
  let best: VideoClip | undefined;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const other of document.clips) {
    if (other.id === clip.id || other.trackId !== clip.trackId) continue;
    const gap = Math.abs(other.start + other.duration - clip.start);
    if (gap <= CUT_TOLERANCE && gap < bestGap && isVisualClip(document, other)) {
      best = other;
      bestGap = gap;
    }
  }
  return best;
}

/** The clip that starts where `clip` ends on the same track, if any. */
export function cutSuccessor(document: EditorDocument, clip: VideoClip): VideoClip | undefined {
  let best: VideoClip | undefined;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const other of document.clips) {
    if (other.id === clip.id || other.trackId !== clip.trackId) continue;
    const gap = Math.abs(clip.start + clip.duration - other.start);
    if (gap <= CUT_TOLERANCE && gap < bestGap && isVisualClip(document, other)) {
      best = other;
      bestGap = gap;
    }
  }
  return best;
}

/** Timeline seconds the outgoing clip can still play past its end (Infinity if unlimited). */
export function outgoingHandle(document: EditorDocument, outgoing: VideoClip): number {
  if (outgoing.kind !== "media") return Number.POSITIVE_INFINITY;
  const asset = document.assets.find((candidate) => candidate.id === outgoing.assetId);
  if (!asset) return 0;
  return sourceHandleAfter(outgoing, asset.duration, asset.kind === "image");
}

export interface TransitionTail {
  /** The outgoing clip A, drawn past its end. */
  outgoing: VideoClip;
  /** The incoming clip's `in` spec. */
  spec: TransitionSpec;
  /** Effective length of the overlap in seconds. */
  duration: number;
}

/**
 * The outgoing clip to keep drawing under `clip` at timeline `time`, when `clip` starts a
 * transition at a cut. Null when there is no transition, no neighbour or the time is outside it.
 */
export function transitionTailFor(
  document: EditorDocument,
  clip: VideoClip,
  time: number,
): TransitionTail | null {
  const spec = clip.transition?.in;
  if (!spec) return null;
  const duration = edgeDuration(clip, "in");
  const clipTime = time - clip.start;
  if (duration <= 0 || clipTime < -0.001 || clipTime >= duration) return null;
  const outgoing = cutPredecessor(document, clip);
  if (!outgoing) return null;
  return { outgoing, spec, duration };
}

/** Why an edge cannot hold `duration`, as a VIDEO_EDITOR_* code, or null when it fits. */
export function transitionProblem(
  document: EditorDocument,
  clip: VideoClip,
  edge: TransitionEdge,
  duration: number,
): string | null {
  if (!isVisualClip(document, clip)) return "VIDEO_EDITOR_TRANSITION_TARGET";
  if (duration > clip.duration + 0.001) return "VIDEO_EDITOR_TRANSITION_DURATION";
  const other = edgeDuration(clip, edge === "in" ? "out" : "in");
  if (duration + other > clip.duration + 0.001) return "VIDEO_EDITOR_TRANSITION_DURATION";
  if (edge === "in") {
    const outgoing = cutPredecessor(document, clip);
    if (outgoing && outgoingHandle(document, outgoing) < duration - 0.001)
      return "VIDEO_EDITOR_TRANSITION_HANDLE";
  }
  return null;
}

/** Largest duration an edge can take right now (for the panel's slider and defaults). */
export function maxTransitionDuration(
  document: EditorDocument,
  clip: VideoClip,
  edge: TransitionEdge,
): number {
  const other = edgeDuration(clip, edge === "in" ? "out" : "in");
  let limit = Math.min(TRANSITION_DURATION_RANGE[1], clip.duration - other);
  if (edge === "in") {
    const outgoing = cutPredecessor(document, clip);
    if (outgoing) limit = Math.min(limit, outgoingHandle(document, outgoing));
  }
  return Math.max(0, roundTime(limit));
}

// ---------------------------------------------------------------------------------------
// Operations.

function clipFor(document: EditorDocument, clipId: string): VideoClip {
  const clip = document.clips.find((candidate) => candidate.id === clipId);
  if (!clip) fail("VIDEO_EDITOR_CLIP_NOT_FOUND");
  return clip;
}

function withTransition(clip: VideoClip, transition: ClipTransition): VideoClip {
  const { transition: _old, ...rest } = clip;
  void _old;
  const keys = (Object.keys(transition) as TransitionEdge[]).filter((edge) => transition[edge]);
  return (keys.length > 0 ? { ...rest, transition } : rest) as VideoClip;
}

function replaceClip(document: EditorDocument, clip: VideoClip): EditorDocument {
  return {
    ...document,
    clips: document.clips.map((candidate) => (candidate.id === clip.id ? clip : candidate)),
  };
}

const edgeSchema = z.enum(TRANSITION_EDGES);
const durationInput = z
  .number()
  .min(TRANSITION_DURATION_RANGE[0])
  .max(TRANSITION_DURATION_RANGE[1]);

const addTransition = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("add_transition"),
      clipId: identifier,
      /** "in": start of the clip (a cut with the clip before it, or from black). "out": its end. */
      edge: edgeSchema,
      transitionType: z.enum(TRANSITION_TYPES),
      /** Seconds. Defaults to 0.5, shortened to fit the clip and the previous clip's spare source. */
      duration: durationInput.optional(),
      easing: z.enum(EASINGS).optional(),
    })
    .strict(),
  (document, operation) => {
    const clip = clipFor(document, operation.clipId);
    if (!isVisualClip(document, clip)) fail("VIDEO_EDITOR_TRANSITION_TARGET");
    let duration = operation.duration;
    if (duration === undefined) {
      duration = Math.min(
        DEFAULT_TRANSITION_DURATION,
        maxTransitionDuration(document, clip, operation.edge),
      );
      duration = roundTime(duration);
      if (duration < TRANSITION_DURATION_RANGE[0]) {
        const problem = transitionProblem(
          document,
          clip,
          operation.edge,
          TRANSITION_DURATION_RANGE[0],
        );
        fail(problem ?? "VIDEO_EDITOR_TRANSITION_DURATION");
      }
    } else {
      const problem = transitionProblem(document, clip, operation.edge, duration);
      if (problem) fail(problem);
    }
    const existing = clip.transition?.[operation.edge];
    const spec: TransitionSpec = {
      type: operation.transitionType,
      duration,
      easing: operation.easing ?? existing?.easing ?? "ease-in-out",
    };
    if (
      existing &&
      existing.type === spec.type &&
      existing.duration === spec.duration &&
      existing.easing === spec.easing
    )
      return null;
    return {
      document: replaceClip(
        document,
        withTransition(clip, { ...clip.transition, [operation.edge]: spec }),
      ),
      label: `Add ${TRANSITION_LABELS[spec.type].toLowerCase()}`,
    };
  },
);

const updateTransition = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("update_transition"),
      clipId: identifier,
      edge: edgeSchema,
      transitionType: z.enum(TRANSITION_TYPES).optional(),
      duration: durationInput.optional(),
      easing: z.enum(EASINGS).optional(),
    })
    .strict(),
  (document, operation) => {
    const clip = clipFor(document, operation.clipId);
    const existing = clip.transition?.[operation.edge];
    if (!existing) fail("VIDEO_EDITOR_TRANSITION_NOT_FOUND");
    const spec: TransitionSpec = {
      type: operation.transitionType ?? existing.type,
      duration: operation.duration ?? existing.duration,
      easing: operation.easing ?? existing.easing,
    };
    if (
      spec.type === existing.type &&
      spec.duration === existing.duration &&
      spec.easing === existing.easing
    )
      return null;
    if (spec.duration !== existing.duration) {
      const problem = transitionProblem(document, clip, operation.edge, spec.duration);
      if (problem) fail(problem);
    }
    return {
      document: replaceClip(
        document,
        withTransition(clip, { ...clip.transition, [operation.edge]: spec }),
      ),
      label: `Change ${TRANSITION_LABELS[spec.type].toLowerCase()}`,
    };
  },
);

const removeTransition = defineFeatureOperation(
  z
    .strictObject({ type: z.literal("remove_transition"), clipId: identifier, edge: edgeSchema })
    .strict(),
  (document, operation) => {
    const clip = clipFor(document, operation.clipId);
    if (!clip.transition?.[operation.edge]) fail("VIDEO_EDITOR_TRANSITION_NOT_FOUND");
    const next: ClipTransition = { ...clip.transition };
    delete next[operation.edge];
    return {
      document: replaceClip(document, withTransition(clip, next)),
      label: "Remove transition",
    };
  },
);

export const transitionFeature = {
  id: "transition",
  title: "Transitions",
  status: { schema: true, operations: true, render: true, ui: true },
  operations: [addTransition, updateTransition, removeTransition] as const,
  validators: [],
  hooks: {
    splitClip({ left, right }) {
      // The cut made by a split has no transition. The left half keeps the start edge,
      // the right half keeps the end edge.
      const transition = left.transition;
      if (!transition) return { left, right };
      const leftNext: ClipTransition = {};
      if (transition.in) leftNext.in = transition.in;
      const rightNext: ClipTransition = {};
      if (transition.out) rightNext.out = transition.out;
      return { left: withTransition(left, leftNext), right: withTransition(right, rightNext) };
    },
  },
  capabilities: {
    enums: { transitionTypes: TRANSITION_TYPES, transitionEdges: TRANSITION_EDGES },
    ranges: { "transition.duration": TRANSITION_DURATION_RANGE },
  },
  agentNotes: [
    "add_transition {clipId, edge: 'in'|'out', transitionType, duration?, easing?} sets a transition on a clip edge (replacing the one there); update_transition {clipId, edge, transitionType?, duration?, easing?} edits it and remove_transition {clipId, edge} deletes it. Types: enums.transitionTypes; duration 0.05..10s (default 0.5, shortened to fit).",
    "A transition BETWEEN two clips on one track is stored as the incoming clip's edge 'in' and plays over the first `duration` seconds after the cut. The outgoing clip keeps playing past its end during it, using spare source media after its out point, so the previous clip needs at least `duration` seconds of unused source (VIDEO_EDITOR_TRANSITION_HANDLE otherwise; images and titles have no limit). With no clip before it, 'in' starts from black; 'out' on a clip ends against black. Only video, image, title and shape clips take transitions; titles and shapes only fade.",
  ],
} satisfies EditorFeature;
