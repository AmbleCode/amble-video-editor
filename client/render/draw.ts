// Stage 8: the blit. Owner: stream C1.
//
// The one place the plan built by the earlier stages is applied to the canvas
// (state.alpha, filters, composite, rotation / flip about the anchor, src -> dest rects).
//
//   media       drawImage straight to the canvas, or, when pixel effects exist, through a
//               scratch canvas that is post-processed first.
//   title/shape the text and shapes stages draw after this one. When the clip has a
//               transform, filters, effects or a blend mode, this stage points
//               `input.ctx` at a full-canvas scratch layer; `overlayFinishStage` (the last
//               stage) restores the real context and blits the layer transformed.
//   adjustment  snapshots the canvas drawn so far, filters it, and writes it back.

import type { BlendMode } from "../../shared/features/composite";
import type { DomCanvas, DomCanvasContext } from "../dom";
import { blendOnto } from "./pixels";
import type { PixelEffect, Rect, RenderFrameState, RenderStage, RenderStageInput } from "./types";

function applyOrientation(ctx: DomCanvasContext, state: RenderFrameState): void {
  const { rotation, flipH, flipV, anchor } = state;
  if (rotation === 0 && !flipH && !flipV) return;
  ctx.translate(anchor.x, anchor.y);
  if (rotation !== 0) ctx.rotate((rotation * Math.PI) / 180);
  if (flipH || flipV) ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.translate(-anchor.x, -anchor.y);
}

/** Runs the effects over the top-left width x height of a scratch context. */
export function runEffects(
  ctx: DomCanvasContext,
  effects: readonly PixelEffect[],
  width: number,
  height: number,
): void {
  let index = 0;
  while (index < effects.length) {
    if (!effects[index]!.pixels) {
      effects[index]!.apply(ctx, width, height);
      index += 1;
      continue;
    }
    // Consecutive byte-level effects share one read and one write.
    let end = index;
    while (end < effects.length && effects[end]!.pixels) end += 1;
    const image = ctx.getImageData(0, 0, width, height);
    for (let step = index; step < end; step += 1) effects[step]!.pixels!(image.data, width, height);
    ctx.putImageData(image, 0, 0);
    index = end;
  }
}

function paint(
  ctx: DomCanvasContext,
  state: RenderFrameState,
  source: Parameters<DomCanvasContext["drawImage"]>[0],
  src: Rect,
  dest: Rect,
  alpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  if (state.filters.length > 0) ctx.filter = state.filters.join(" ");
  if (state.composite !== "source-over") ctx.globalCompositeOperation = state.composite;
  applyOrientation(ctx, state);
  ctx.drawImage(source, src.x, src.y, src.w, src.h, dest.x, dest.y, dest.w, dest.h);
  ctx.restore();
}

/**
 * Per-pixel blend for engines whose canvas lacks the blend mode's compositing operation:
 * the backdrop is read, the layer is painted alone on a cleared canvas, read back, blended
 * in software and written over the backdrop.
 */
function paintBlended(input: RenderStageInput, draw: () => void): void {
  const { ctx, state, canvasWidth: width, canvasHeight: height } = input;
  if (!state.blendFallback) {
    draw();
    return;
  }
  const backdrop = ctx.getImageData(0, 0, width, height);
  ctx.clearRect(0, 0, width, height);
  draw();
  const layer = ctx.getImageData(0, 0, width, height);
  blendOnto(backdrop.data, layer.data, state.blendFallback as BlendMode, 1);
  ctx.putImageData(backdrop, 0, 0);
}

function drawMedia(input: RenderStageInput): void {
  const { element, asset, state, ctx } = input;
  if (!element || asset?.kind === "audio") return;
  const { src, dest } = state;
  if (state.effects.length === 0) {
    paintBlended(input, () => paint(ctx, state, element, src, dest, state.alpha));
    return;
  }
  // Effects path: render to a scratch canvas sized to the destination (capped at twice the
  // canvas so a heavily scaled clip does not allocate a huge bitmap), post-process, then
  // blit. Filters and blending apply on the final blit, not inside the scratch draw.
  const shrink = Math.min(
    1,
    (2 * input.canvasWidth) / Math.max(1, dest.w),
    (2 * input.canvasHeight) / Math.max(1, dest.h),
  );
  const width = Math.max(1, Math.ceil(dest.w * shrink));
  const height = Math.max(1, Math.ceil(dest.h * shrink));
  const canvas = input.scratch(width, height);
  const scratch = canvas.getContext("2d");
  if (!scratch) return;
  scratch.clearRect(0, 0, width, height);
  scratch.drawImage(element, src.x, src.y, src.w, src.h, 0, 0, width, height);
  runEffects(scratch, state.effects, width, height);
  paintBlended(input, () =>
    paint(ctx, state, canvas, { x: 0, y: 0, w: width, h: height }, dest, state.alpha),
  );
}

// ---------------------------------------------------------------------------------
// Title and shape layers

interface OverlayLayer {
  original: DomCanvasContext;
  target: DomCanvasContext;
  canvas: DomCanvas;
}
const overlayLayers = new WeakMap<RenderStageInput, OverlayLayer>();

function movedFromCanvas(state: RenderFrameState, width: number, height: number): boolean {
  const { dest } = state;
  return (
    Math.abs(dest.x) > 0.01 ||
    Math.abs(dest.y) > 0.01 ||
    Math.abs(dest.w - width) > 0.01 ||
    Math.abs(dest.h - height) > 0.01
  );
}

function beginOverlay(input: RenderStageInput): void {
  const { state, canvasWidth: width, canvasHeight: height } = input;
  const needsLayer =
    state.effects.length > 0 ||
    state.filters.length > 0 ||
    state.composite !== "source-over" ||
    !!state.blendFallback ||
    state.rotation !== 0 ||
    state.flipH ||
    state.flipV ||
    movedFromCanvas(state, width, height);
  if (!needsLayer) return;
  const canvas = input.scratch(width, height);
  const target = canvas.getContext("2d");
  if (!target) return;
  target.save();
  target.clearRect(0, 0, width, height);
  overlayLayers.set(input, { original: input.ctx, target, canvas });
  input.ctx = target;
}

/** Last stage: puts a title or shape layer back on the real canvas with its transform. */
export const overlayFinishStage: RenderStage = {
  id: "finish",
  run(input) {
    const layer = overlayLayers.get(input);
    if (!layer) return;
    overlayLayers.delete(input);
    const { state, canvasWidth: width, canvasHeight: height } = input;
    layer.target.restore();
    input.ctx = layer.original;
    runEffects(layer.target, state.effects, width, height);
    // The layer already carries the clip's alpha (the text and shape stages draw with it).
    paintBlended(input, () =>
      paint(
        layer.original,
        state,
        layer.canvas,
        { x: 0, y: 0, w: width, h: height },
        state.dest,
        1,
      ),
    );
  },
};

// ---------------------------------------------------------------------------------
// Adjustment layers

function drawAdjustment(input: RenderStageInput): void {
  const { ctx, state, canvasWidth: width, canvasHeight: height } = input;
  if (state.filters.length === 0 && state.effects.length === 0) return;
  const main = (ctx as { canvas?: DomCanvas }).canvas;
  if (!main) return;
  const canvas = input.scratch(width, height);
  const scratch = canvas.getContext("2d");
  if (!scratch) return;
  scratch.save();
  scratch.clearRect(0, 0, width, height);
  scratch.globalAlpha = 1;
  if (state.filters.length > 0) scratch.filter = state.filters.join(" ");
  scratch.drawImage(main, 0, 0, width, height, 0, 0, width, height);
  scratch.restore();
  runEffects(scratch, state.effects, width, height);
  // Opacity is the strength of the adjustment: it mixes the adjusted copy over the original.
  const flat: RenderFrameState = { ...state, filters: [], rotation: 0, flipH: false, flipV: false };
  paintBlended(input, () =>
    paint(
      ctx,
      flat,
      canvas,
      { x: 0, y: 0, w: width, h: height },
      { x: 0, y: 0, w: width, h: height },
      state.alpha,
    ),
  );
}

export const drawStage: RenderStage = {
  id: "draw",
  run(input) {
    const { clip } = input;
    if (clip.kind === "media") drawMedia(input);
    else if (clip.kind === "title" || clip.kind === "shape") beginOverlay(input);
    else if (clip.kind === "adjustment") drawAdjustment(input);
  },
};
