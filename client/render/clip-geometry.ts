// Pure layout maths for crop, fit and transform. Used by the transform render stage and by
// the on-canvas handles, so what you drag is exactly what is drawn. Owner: stream C1.

import type { ClipCrop, ClipTransform, FitMode } from "../../shared/features/transform";
import type { Point, Rect } from "./types";

export interface MediaLayoutInput {
  canvasWidth: number;
  canvasHeight: number;
  sourceWidth: number;
  sourceHeight: number;
  crop: ClipCrop;
  fit: FitMode;
}

export interface MediaLayout {
  /** The part of the source to show, in source pixels. */
  src: Rect;
  /** Where it lands on the canvas before the transform. */
  base: Rect;
}

/** Crop first, then fit the cropped picture to the canvas. */
export function layoutMedia(input: MediaLayoutInput): MediaLayout {
  const { canvasWidth: width, canvasHeight: height } = input;
  const sourceWidth = input.sourceWidth || width;
  const sourceHeight = input.sourceHeight || height;
  const { crop } = input;
  let src: Rect = {
    x: sourceWidth * crop.l,
    y: sourceHeight * crop.t,
    w: Math.max(1, sourceWidth * (1 - crop.l - crop.r)),
    h: Math.max(1, sourceHeight * (1 - crop.t - crop.b)),
  };
  if (input.fit === "stretch") {
    return { src, base: { x: 0, y: 0, w: width, h: height } };
  }
  if (input.fit === "cover") {
    // Fill the canvas and trim the overflow from the source instead of drawing off canvas.
    const canvasRatio = width / height;
    const srcRatio = src.w / src.h;
    if (srcRatio > canvasRatio) {
      const w = src.h * canvasRatio;
      src = { x: src.x + (src.w - w) / 2, y: src.y, w, h: src.h };
    } else {
      const h = src.w / canvasRatio;
      src = { x: src.x, y: src.y + (src.h - h) / 2, w: src.w, h };
    }
    return { src, base: { x: 0, y: 0, w: width, h: height } };
  }
  const scale = Math.min(width / src.w, height / src.h);
  const drawWidth = src.w * scale;
  const drawHeight = src.h * scale;
  return {
    src,
    base: { x: (width - drawWidth) / 2, y: (height - drawHeight) / 2, w: drawWidth, h: drawHeight },
  };
}

export interface Placement {
  dest: Rect;
  anchor: Point;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
}

/** The anchor in pixels: a fraction of `frame` (the picture for media, the canvas for layers). */
export function anchorPoint(
  frame: Rect,
  transform: Pick<ClipTransform, "anchorX" | "anchorY">,
): Point {
  return { x: frame.x + transform.anchorX * frame.w, y: frame.y + transform.anchorY * frame.h };
}

/**
 * Scale `base` about the anchor, then offset it by (x, y) canvas fractions. Rotation and
 * flips are carried through; the draw stage applies them about the returned anchor.
 */
export function placeRect(
  base: Rect,
  anchorFrame: Rect,
  transform: ClipTransform,
  canvasWidth: number,
  canvasHeight: number,
): Placement {
  const origin = anchorPoint(anchorFrame, transform);
  const offsetX = transform.x * canvasWidth;
  const offsetY = transform.y * canvasHeight;
  const s = transform.scale;
  return {
    dest: {
      x: origin.x + (base.x - origin.x) * s + offsetX,
      y: origin.y + (base.y - origin.y) * s + offsetY,
      w: base.w * s,
      h: base.h * s,
    },
    anchor: { x: origin.x + offsetX, y: origin.y + offsetY },
    rotation: transform.rotation,
    flipH: transform.flipH,
    flipV: transform.flipV,
  };
}

/** A canvas point mapped through the transform of a placement (flip, scale, rotate about the anchor). */
export function mapPoint(
  point: Point,
  anchorFrame: Rect,
  transform: ClipTransform,
  canvasWidth: number,
  canvasHeight: number,
): Point {
  const origin = anchorPoint(anchorFrame, transform);
  const s = transform.scale;
  let dx = (point.x - origin.x) * s;
  let dy = (point.y - origin.y) * s;
  if (transform.flipH) dx = -dx;
  if (transform.flipV) dy = -dy;
  const angle = (transform.rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: origin.x + transform.x * canvasWidth + dx * cos - dy * sin,
    y: origin.y + transform.y * canvasHeight + dx * sin + dy * cos,
  };
}

/** The four corners (tl, tr, br, bl) of `base` after the transform. */
export function transformedCorners(
  base: Rect,
  anchorFrame: Rect,
  transform: ClipTransform,
  canvasWidth: number,
  canvasHeight: number,
): [Point, Point, Point, Point] {
  const corners: Point[] = [
    { x: base.x, y: base.y },
    { x: base.x + base.w, y: base.y },
    { x: base.x + base.w, y: base.y + base.h },
    { x: base.x, y: base.y + base.h },
  ];
  return corners.map((corner) =>
    mapPoint(corner, anchorFrame, transform, canvasWidth, canvasHeight),
  ) as [Point, Point, Point, Point];
}

/** Axis-aligned bounds of a set of points. */
export function boundsOf(points: readonly Point[]): Rect {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * Snaps a moved bounding box to the canvas centre and edges. `box` is the bounds after
 * the move; returns the correction to add (in canvas pixels) and the guides that fired.
 */
export function snapBox(
  box: Rect,
  canvasWidth: number,
  canvasHeight: number,
  threshold: number,
): { dx: number; dy: number; vertical: number | null; horizontal: number | null } {
  const pick = (candidates: { value: number; target: number }[]) => {
    let best: { shift: number; target: number } | null = null;
    for (const candidate of candidates) {
      const shift = candidate.target - candidate.value;
      if (Math.abs(shift) <= threshold && (!best || Math.abs(shift) < Math.abs(best.shift))) {
        best = { shift, target: candidate.target };
      }
    }
    return best;
  };
  const x = pick([
    { value: box.x + box.w / 2, target: canvasWidth / 2 },
    { value: box.x, target: 0 },
    { value: box.x + box.w, target: canvasWidth },
  ]);
  const y = pick([
    { value: box.y + box.h / 2, target: canvasHeight / 2 },
    { value: box.y, target: 0 },
    { value: box.y + box.h, target: canvasHeight },
  ]);
  return {
    dx: x?.shift ?? 0,
    dy: y?.shift ?? 0,
    vertical: x?.target ?? null,
    horizontal: y?.target ?? null,
  };
}

/** Snaps an angle (degrees) to multiples of `step` when within `tolerance`. */
export function snapAngle(angle: number, step = 45, tolerance = 3): number {
  const nearest = Math.round(angle / step) * step;
  return Math.abs(angle - nearest) <= tolerance ? nearest : angle;
}
