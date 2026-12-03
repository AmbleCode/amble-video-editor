// Pure maths behind the on-canvas handles: where the selected clip sits, and how a drag
// changes its transform. All coordinates are canvas pixels (the project resolution).
// Stream C1 owns this file.

import type { EditorDocument, VideoClip } from "../../shared/editor";
import {
  TRANSFORM_RANGES,
  resolveCrop,
  resolveFit,
  resolveTransform,
  type ClipTransform,
} from "../../shared/features/transform";
import {
  anchorPoint,
  boundsOf,
  layoutMedia,
  mapPoint,
  snapAngle,
  snapBox,
  transformedCorners,
} from "../render/clip-geometry";
import type { Point, Rect } from "../render/types";

export interface HandleModel {
  /** The clip's content box before the transform. */
  base: Rect;
  /** Frame the anchor fractions refer to: the box itself for media, the canvas for layers. */
  anchorFrame: Rect;
  transform: ClipTransform;
  canvasWidth: number;
  canvasHeight: number;
}

/** Rough box of a title as the text stage lays it out (single or wrapped lines, centred). */
export function estimateTitleBox(
  clip: Extract<VideoClip, { kind: "title" }>,
  width: number,
  height: number,
  documentHeight: number,
): Rect {
  const font = Math.max(8, clip.title.fontSize * (height / documentHeight));
  const padding = Math.max(8, font * 0.25);
  const maxWidth = width * 0.86;
  const characters = Math.max(1, clip.title.text.length);
  const natural = characters * font * 0.55;
  const lines = Math.max(1, Math.ceil(natural / maxWidth));
  const boxWidth = Math.min(maxWidth, natural) + padding * 2;
  const boxHeight = lines * font * 1.2 + padding * 2;
  const y =
    clip.title.position === "top"
      ? height * 0.12
      : clip.title.position === "middle"
        ? (height - boxHeight) / 2
        : height * 0.88 - boxHeight;
  return { x: (width - boxWidth) / 2, y, w: boxWidth, h: boxHeight };
}

/** The handle model for a clip, or null when it has nothing to grab (audio, adjustment). */
export function handleModel(clip: VideoClip, document: EditorDocument): HandleModel | null {
  const width = document.width;
  const height = document.height;
  const canvas: Rect = { x: 0, y: 0, w: width, h: height };
  const transform = resolveTransform(clip);
  if (clip.kind === "media") {
    const asset = document.assets.find((candidate) => candidate.id === clip.assetId);
    if (!asset || asset.kind === "audio") return null;
    const layout = layoutMedia({
      canvasWidth: width,
      canvasHeight: height,
      sourceWidth: asset.width ?? 0,
      sourceHeight: asset.height ?? 0,
      crop: resolveCrop(clip),
      fit: resolveFit(clip),
    });
    return {
      base: layout.base,
      anchorFrame: layout.base,
      transform,
      canvasWidth: width,
      canvasHeight: height,
    };
  }
  if (clip.kind === "title") {
    return {
      base: estimateTitleBox(clip, width, height, document.height),
      anchorFrame: canvas,
      transform,
      canvasWidth: width,
      canvasHeight: height,
    };
  }
  if (clip.kind === "shape") {
    const { x, y, width: w, height: h } = clip.shape;
    return {
      base: { x: x * width, y: y * height, w: w * width, h: h * height },
      anchorFrame: canvas,
      transform,
      canvasWidth: width,
      canvasHeight: height,
    };
  }
  return null;
}

export const withTransform = (model: HandleModel, transform: ClipTransform): HandleModel => ({
  ...model,
  transform,
});

export function corners(model: HandleModel): [Point, Point, Point, Point] {
  return transformedCorners(
    model.base,
    model.anchorFrame,
    model.transform,
    model.canvasWidth,
    model.canvasHeight,
  );
}

/** The fixed point of scale and rotation, on the canvas, after the offset. */
export function pivot(model: HandleModel): Point {
  const origin = anchorPoint(model.anchorFrame, model.transform);
  return {
    x: origin.x + model.transform.x * model.canvasWidth,
    y: origin.y + model.transform.y * model.canvasHeight,
  };
}

export function centre(model: HandleModel): Point {
  return mapPoint(
    { x: model.base.x + model.base.w / 2, y: model.base.y + model.base.h / 2 },
    model.anchorFrame,
    model.transform,
    model.canvasWidth,
    model.canvasHeight,
  );
}

const clamp = (value: number, range: readonly [number, number]): number =>
  Math.min(range[1], Math.max(range[0], value));
const round = (value: number): number => Math.round(value * 10_000) / 10_000;

export interface MoveResult {
  x: number;
  y: number;
  /** Canvas x / y of the guide lines that fired, or null. */
  guideX: number | null;
  guideY: number | null;
}

/** Moves by (dx, dy) canvas pixels, snapping the bounding box to the canvas centre and edges. */
export function moveBy(
  model: HandleModel,
  dx: number,
  dy: number,
  threshold: number,
  snap = true,
): MoveResult {
  const { transform, canvasWidth, canvasHeight } = model;
  let x = clamp(transform.x + dx / canvasWidth, TRANSFORM_RANGES.x);
  let y = clamp(transform.y + dy / canvasHeight, TRANSFORM_RANGES.y);
  let guideX: number | null = null;
  let guideY: number | null = null;
  if (snap) {
    const moved = withTransform(model, { ...transform, x, y });
    const fix = snapBox(boundsOf(corners(moved)), canvasWidth, canvasHeight, threshold);
    x = clamp(x + fix.dx / canvasWidth, TRANSFORM_RANGES.x);
    y = clamp(y + fix.dy / canvasHeight, TRANSFORM_RANGES.y);
    guideX = fix.vertical;
    guideY = fix.horizontal;
  }
  return { x: round(x), y: round(y), guideX, guideY };
}

/** Scale after dragging a corner from `start` to `pointer` (both canvas points). */
export function scaleTo(model: HandleModel, start: Point, pointer: Point): number {
  const fixed = pivot(model);
  const before = Math.hypot(start.x - fixed.x, start.y - fixed.y);
  const after = Math.hypot(pointer.x - fixed.x, pointer.y - fixed.y);
  if (before < 1e-6) return model.transform.scale;
  return round(clamp(model.transform.scale * (after / before), TRANSFORM_RANGES.scale));
}

/** Rotation (degrees, -180..180) after dragging the rotate handle from `start` to `pointer`. */
export function rotateTo(model: HandleModel, start: Point, pointer: Point, snap = true): number {
  const fixed = pivot(model);
  const angle = (point: Point) =>
    (Math.atan2(point.y - fixed.y, point.x - fixed.x) * 180) / Math.PI;
  let rotation = model.transform.rotation + (angle(pointer) - angle(start));
  rotation = ((((rotation + 180) % 360) + 360) % 360) - 180;
  if (snap) rotation = snapAngle(rotation, 45, 3);
  return round(clamp(rotation, TRANSFORM_RANGES.rotation));
}

/** Arrow-key nudge: one canvas pixel, ten with shift. */
export function nudge(
  model: HandleModel,
  key: string,
  big: boolean,
): { x: number; y: number } | null {
  const step = big ? 10 : 1;
  const delta = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  }[key];
  if (!delta) return null;
  return {
    x: round(clamp(model.transform.x + delta[0]! / model.canvasWidth, TRANSFORM_RANGES.x)),
    y: round(clamp(model.transform.y + delta[1]! / model.canvasHeight, TRANSFORM_RANGES.y)),
  };
}
