// Stage 6: blend mode, mask and chroma key. Owner: stream C1.
//
// Blend: every mode in BLEND_MODES maps to a canvas compositing operation, set on the
// final blit. If the engine's canvas does not accept the operation (checked by writing it
// and reading it back), the stage sets `state.blendFallback` and the draw stage blends
// per pixel instead (pixels.ts, blendOnto).
// Mask and chroma key are pixel effects on the clip's own layer: chroma key runs first so
// later effects see the keyed alpha, the mask runs last.

import {
  resolveBlendMode,
  resolveChromaKey,
  resolveMask,
  type BlendMode,
} from "../../shared/features/composite";
import type { DomCanvasContext } from "../dom";
import { chromaKeyPixels, maskPixels, pixelEffect } from "./pixels";
import type { RenderStage } from "./types";

/** Canvas globalCompositeOperation for a schema blend mode. */
export function blendToComposite(mode: BlendMode): string {
  if (mode === "normal") return "source-over";
  if (mode === "add") return "lighter";
  return mode;
}

const support = new WeakMap<object, Map<string, boolean>>();

/** True when the context keeps `operation` after it is assigned. */
export function supportsComposite(ctx: DomCanvasContext, operation: string): boolean {
  let known = support.get(ctx);
  if (!known) {
    known = new Map();
    support.set(ctx, known);
  }
  const cached = known.get(operation);
  if (cached !== undefined) return cached;
  const previous = ctx.globalCompositeOperation;
  ctx.globalCompositeOperation = operation;
  const accepted = ctx.globalCompositeOperation === operation;
  ctx.globalCompositeOperation = previous;
  known.set(operation, accepted);
  return accepted;
}

export const compositeStage: RenderStage = {
  id: "composite",
  run(input) {
    const { clip, state, ctx } = input;
    const mode = resolveBlendMode(clip);
    if (mode !== "normal") {
      const operation = blendToComposite(mode);
      if (supportsComposite(ctx, operation)) state.composite = operation;
      else state.blendFallback = mode;
    }
    if (clip.kind === "media") {
      const key = resolveChromaKey(clip);
      if (key?.enabled) {
        state.effects.unshift(pixelEffect("chroma-key", (data) => chromaKeyPixels(data, key)));
      }
    }
    const mask = resolveMask(clip);
    if (mask) {
      state.effects.push(
        pixelEffect("mask", (data, width, height) => maskPixels(data, width, height, mask)),
      );
    }
  },
};
