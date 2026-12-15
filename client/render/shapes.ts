// Stage 10: shape clips (shapes, stickers, SVG). Owner: stream E.
//
// Draws clip.shape (shared/features/shapes.ts) in canvas coordinates: x/y/width/height are
// fractions of the canvas from the top-left, fill/stroke are hex colours and strokeWidth is
// in project pixels (scaled by canvasHeight / document.height). The clip's alpha is
// state.alpha. Move, scale, rotate, filters and blend modes are applied by the draw stage
// to the whole layer (`input.ctx` may be that layer), so this stage never repeats them.
// SVG artwork is drawn from an <img> built from the sanitiser's rebuilt markup (shared
// features/svg.ts); nothing else ever reaches the image loader.

import type { ShapeStyle } from "../../shared/features/shapes";
import { sanitizeSvg, svgDataUrl } from "../../shared/features/svg";
import { browserWindow, type DomCanvasContext, type DomImage } from "../dom";
import {
  hexToRgba,
  polyPath,
  polygonPoints,
  roundedRectPath,
  starPoints,
  type Box,
} from "./overlay-geometry";
import type { RenderStage } from "./types";

export interface ShapePaint {
  canvasWidth: number;
  canvasHeight: number;
  /** Canvas pixels per project pixel (canvasHeight / document.height). */
  scale: number;
  alpha: number;
}

export type SvgImageLoader = (svg: string) => Promise<DomImage | null>;

const MAX_CACHED_IMAGES = 32;
const IMAGE_TIMEOUT_MS = 4_000;
const images = new Map<string, Promise<DomImage | null>>();

/** Loads sanitised SVG markup as an image (cached). Markup that fails the sanitiser yields null. */
export const loadSvgImage: SvgImageLoader = (svg) => {
  const cached = images.get(svg);
  if (cached) return cached;
  const result = sanitizeSvg(svg);
  const browser = browserWindow();
  let pending: Promise<DomImage | null>;
  if (!result.ok || result.svg !== svg || !browser) {
    pending = Promise.resolve(null);
  } else {
    const image = new browser.Image();
    pending = new Promise<DomImage | null>((resolve) => {
      const timer = browser.setTimeout(() => resolve(null), IMAGE_TIMEOUT_MS);
      image.addEventListener("load", () => {
        browser.clearTimeout(timer);
        resolve(image);
      });
      image.addEventListener("error", () => {
        browser.clearTimeout(timer);
        resolve(null);
      });
      image.src = svgDataUrl(result.svg);
    });
  }
  if (images.size >= MAX_CACHED_IMAGES) images.clear();
  images.set(svg, pending);
  return pending;
};

export function shapeBox(shape: ShapeStyle, canvasWidth: number, canvasHeight: number): Box {
  return {
    x: shape.x * canvasWidth,
    y: shape.y * canvasHeight,
    w: shape.width * canvasWidth,
    h: shape.height * canvasHeight,
  };
}

const EMOJI_FONT =
  '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';

/** Closed outline of a speech bubble: rounded body with a tail at the bottom left. */
function bubblePath(ctx: DomCanvasContext, box: Box, cornerRadius: number): void {
  const bodyHeight = box.h * 0.8;
  const bottom = box.y + bodyHeight;
  const r = Math.max(
    0,
    Math.min(cornerRadius * Math.min(box.w, bodyHeight) * 0.5, box.w / 2 - 1, bodyHeight / 2 - 1),
  );
  const tailLeft = Math.max(box.x + r + 1, box.x + box.w * 0.16);
  const tailRight = Math.min(box.x + box.w - r - 1, tailLeft + box.w * 0.2);
  const tip = { x: box.x + box.w * 0.1, y: box.y + box.h };
  ctx.moveTo(box.x + r, box.y);
  ctx.lineTo(box.x + box.w - r, box.y);
  if (r > 0) ctx.arc(box.x + box.w - r, box.y + r, r, -Math.PI / 2, 0);
  ctx.lineTo(box.x + box.w, bottom - r);
  if (r > 0) ctx.arc(box.x + box.w - r, bottom - r, r, 0, Math.PI / 2);
  ctx.lineTo(tailRight, bottom);
  ctx.lineTo(tip.x, tip.y);
  ctx.lineTo(tailLeft, bottom);
  ctx.lineTo(box.x + r, bottom);
  if (r > 0) ctx.arc(box.x + r, bottom - r, r, Math.PI / 2, Math.PI);
  ctx.lineTo(box.x, box.y + r);
  if (r > 0) ctx.arc(box.x + r, box.y + r, r, Math.PI, (Math.PI * 3) / 2);
  ctx.closePath();
}

function applyShadow(ctx: DomCanvasContext, shape: ShapeStyle, scale: number): void {
  const shadow = shape.shadow;
  if (!shadow || shadow.opacity <= 0) return;
  ctx.shadowColor = hexToRgba(shadow.color, shadow.opacity);
  ctx.shadowBlur = shadow.blur * scale;
  ctx.shadowOffsetX = shadow.x * scale;
  ctx.shadowOffsetY = shadow.y * scale;
}

function clearShadow(ctx: DomCanvasContext): void {
  ctx.shadowColor = "rgba(0, 0, 0, 0)";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

/** Draws one shape clip. Resolves when any image it needed has loaded. */
export async function drawShape(
  ctx: DomCanvasContext,
  shape: ShapeStyle,
  paint: ShapePaint,
  loadImage: SvgImageLoader = loadSvgImage,
): Promise<void> {
  const box = shapeBox(shape, paint.canvasWidth, paint.canvasHeight);
  if (box.w <= 0 || box.h <= 0 || paint.alpha <= 0) return;
  const strokePx = shape.strokeWidth * paint.scale;
  const fillAlpha = paint.alpha * (shape.fillOpacity ?? 1);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  let image: DomImage | null = null;
  if (shape.type === "svg") {
    image = shape.svg ? await loadImage(shape.svg) : null;
    if (!image) return;
  }
  ctx.save();
  if (shape.flipX || shape.flipY) {
    ctx.translate(cx, cy);
    ctx.scale(shape.flipX ? -1 : 1, shape.flipY ? -1 : 1);
    ctx.translate(-cx, -cy);
  }
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  if (shape.type === "svg" && image) {
    ctx.globalAlpha = paint.alpha;
    applyShadow(ctx, shape, paint.scale);
    ctx.drawImage(image, box.x, box.y, box.w, box.h);
  } else if (shape.type === "sticker") {
    const size = Math.max(4, Math.min(box.w, box.h) * 0.82);
    ctx.globalAlpha = paint.alpha;
    ctx.font = `${size}px ${EMOJI_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    applyShadow(ctx, shape, paint.scale);
    ctx.fillStyle = "#000000";
    ctx.fillText(shape.emoji ?? "", cx, cy + size * 0.06, box.w);
  } else if (shape.type === "line" || shape.type === "arrow") {
    const color = strokePx > 0 ? shape.stroke : shape.fill;
    const width = strokePx > 0 ? strokePx : 6 * paint.scale;
    const start = { x: box.x, y: box.y };
    const end = { x: box.x + box.w, y: box.y + box.h };
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    ctx.globalAlpha = paint.alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    applyShadow(ctx, shape, paint.scale);
    let shaftEnd = end;
    let head: [number, number, number, number, number, number] | null = null;
    if (shape.type === "arrow" && length > 0) {
      const headLength = Math.min(length * 0.5, Math.max(width * 3.5, 14 * paint.scale));
      const ux = (end.x - start.x) / length;
      const uy = (end.y - start.y) / length;
      const baseX = end.x - ux * headLength;
      const baseY = end.y - uy * headLength;
      const half = headLength * 0.5;
      head = [
        end.x,
        end.y,
        baseX - uy * half,
        baseY + ux * half,
        baseX + uy * half,
        baseY - ux * half,
      ];
      shaftEnd = { x: baseX + ux * headLength * 0.2, y: baseY + uy * headLength * 0.2 };
    }
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(shaftEnd.x, shaftEnd.y);
    ctx.stroke();
    if (head) {
      clearShadow(ctx);
      ctx.beginPath();
      ctx.moveTo(head[0], head[1]);
      ctx.lineTo(head[2], head[3]);
      ctx.lineTo(head[4], head[5]);
      ctx.closePath();
      ctx.fill();
    }
  } else {
    ctx.beginPath();
    const radius = shape.cornerRadius * Math.min(box.w, box.h) * 0.5;
    if (shape.type === "ellipse") {
      ctx.ellipse(cx, cy, box.w / 2, box.h / 2, 0, 0, Math.PI * 2);
    } else if (shape.type === "triangle") {
      polyPath(ctx, [
        { x: cx, y: box.y },
        { x: box.x + box.w, y: box.y + box.h },
        { x: box.x, y: box.y + box.h },
      ]);
    } else if (shape.type === "star") {
      polyPath(ctx, starPoints(box, shape.sides ?? 5, shape.innerRadius ?? 0.45));
    } else if (shape.type === "polygon") {
      polyPath(ctx, polygonPoints(box, shape.sides ?? 6));
    } else if (shape.type === "speech-bubble") {
      bubblePath(ctx, box, shape.cornerRadius);
    } else {
      roundedRectPath(ctx, box.x, box.y, box.w, box.h, radius);
    }
    const filled = fillAlpha > 0;
    if (filled) {
      ctx.globalAlpha = fillAlpha;
      ctx.fillStyle = shape.fill;
      applyShadow(ctx, shape, paint.scale);
      ctx.fill();
      clearShadow(ctx);
    }
    if (strokePx > 0) {
      ctx.globalAlpha = paint.alpha;
      ctx.strokeStyle = shape.stroke;
      ctx.lineWidth = strokePx;
      if (!filled) applyShadow(ctx, shape, paint.scale);
      ctx.stroke();
    }
  }
  ctx.restore();
}

export const shapesStage: RenderStage = {
  id: "shapes",
  async run(input) {
    if (input.clip.kind !== "shape" || !input.clip.shape) return;
    await drawShape(input.ctx, input.clip.shape, {
      canvasWidth: input.canvasWidth,
      canvasHeight: input.canvasHeight,
      scale: input.canvasHeight / input.document.height,
      alpha: input.state.alpha,
    });
  },
};
