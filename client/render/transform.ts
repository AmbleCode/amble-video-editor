// Stage 3: transform, crop and fit -> state.src / state.dest / rotation / flip / anchor.
// Owner: stream C1.
//
// Media clips: crop the source, fit it to the canvas (contain, cover or stretch), then
// scale about the anchor, offset by (x, y) and hand rotation and flips to the draw stage.
// Title and shape clips are drawn as a full-canvas layer by their own stages, so the
// same transform maps that layer (see draw.ts); anchorX/anchorY are canvas fractions there.
// Adjustment layers have no geometry. Keyframed values arrive through animated().

import {
  resolveCrop,
  resolveFit,
  resolveTransform,
  type ClipTransform,
} from "../../shared/features/transform";
import { layoutMedia, placeRect } from "./clip-geometry";
import { animated } from "./pipeline";
import type { RenderFrameState, RenderStage } from "./types";

/** The clip's transform with keyframe values for this frame folded in. */
export function animatedTransform(state: RenderFrameState, base: ClipTransform): ClipTransform {
  return {
    x: animated(state, "transform.x", base.x),
    y: animated(state, "transform.y", base.y),
    scale: Math.max(0.01, animated(state, "transform.scale", base.scale)),
    rotation: animated(state, "transform.rotation", base.rotation),
    anchorX: animated(state, "transform.anchorX", base.anchorX),
    anchorY: animated(state, "transform.anchorY", base.anchorY),
    flipH: base.flipH,
    flipV: base.flipV,
  };
}

export const transformStage: RenderStage = {
  id: "transform",
  run(input) {
    const { clip, state } = input;
    if (clip.kind === "adjustment") return;
    const { canvasWidth: width, canvasHeight: height } = input;
    const transform = animatedTransform(state, resolveTransform(clip));
    if (clip.kind === "media") {
      if (input.asset?.kind === "audio") return;
      const layout = layoutMedia({
        canvasWidth: width,
        canvasHeight: height,
        sourceWidth: input.sourceWidth,
        sourceHeight: input.sourceHeight,
        crop: resolveCrop(clip),
        fit: resolveFit(clip),
      });
      const placed = placeRect(layout.base, layout.base, transform, width, height);
      state.src = layout.src;
      state.dest = placed.dest;
      state.anchor = placed.anchor;
      state.rotation = placed.rotation;
      state.flipH = placed.flipH;
      state.flipV = placed.flipV;
      return;
    }
    // Title and shape clips: the layer is the whole canvas.
    const canvas = { x: 0, y: 0, w: width, h: height };
    const placed = placeRect(canvas, canvas, transform, width, height);
    state.src = canvas;
    state.dest = placed.dest;
    state.anchor = placed.anchor;
    state.rotation = placed.rotation;
    state.flipH = placed.flipH;
    state.flipV = placed.flipV;
  },
};
