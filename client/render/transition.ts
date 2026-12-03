// Stage 7: transitions. Owner: stream C2.
//
// Model and data rules are documented in shared/features/transition.ts. This stage turns
// the active transition into a TransitionPose (pure maths, shared with the panel's previews)
// and applies it to the frame plan:
//   alpha            -> state.alpha (multiplied)
//   offset / scale   -> state.dest and state.anchor (moves/scales the placed clip)
//   reveal / tint    -> PixelEffects, which the draw stage runs on a scratch canvas
// Three cases reach here: a clip inside its own `in` or `out` window, and the outgoing TAIL
// of a cut (input.tail, set by the engine), which is the previous clip drawn past its end
// underneath the incoming clip. Title and shape clips only take the opacity part.

import {
  activeTransition,
  cutPredecessor,
  overlayAlphaForPose,
  transitionPose,
  type Reveal,
  type TransitionPose,
} from "../../shared/features/transition";
import { ease } from "../../shared/features/easing";
import type { DomCanvasContext } from "../dom";
import type { PixelEffect, RenderFrameState, RenderStage } from "./types";

/** A fixed 0..1 value per grid cell, so the dissolve pattern does not flicker. */
function cellNoise(column: number, row: number): number {
  let hash = Math.imul(column + 1, 73_856_093) ^ Math.imul(row + 1, 19_349_663);
  hash = Math.imul(hash ^ (hash >>> 13), 1_274_126_177);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4_294_967_296;
}
const DITHER_COLUMNS = 32;

export function revealEffect(reveal: Reveal): PixelEffect {
  return {
    id: `transition-${reveal.kind}`,
    apply(ctx: DomCanvasContext, width: number, height: number) {
      ctx.save();
      ctx.fillStyle = "#000000";
      ctx.globalAlpha = 1;
      if (reveal.kind === "rect") {
        ctx.globalCompositeOperation = "destination-in";
        ctx.fillRect(
          reveal.x0 * width,
          reveal.y0 * height,
          Math.max(0, (reveal.x1 - reveal.x0) * width),
          Math.max(0, (reveal.y1 - reveal.y0) * height),
        );
      } else if (reveal.kind === "circle") {
        ctx.globalCompositeOperation = "destination-in";
        ctx.beginPath();
        ctx.arc(
          width / 2,
          height / 2,
          Math.max(0, reveal.radius) * (Math.hypot(width, height) / 2),
          0,
          Math.PI * 2,
        );
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.globalCompositeOperation = "destination-out";
        const cell = width / DITHER_COLUMNS;
        const rows = Math.ceil(height / cell);
        for (let row = 0; row < rows; row += 1) {
          for (let column = 0; column < DITHER_COLUMNS; column += 1) {
            if (cellNoise(column, row) >= reveal.amount) {
              ctx.fillRect(column * cell, row * cell, cell + 1, cell + 1);
            }
          }
        }
      }
      ctx.restore();
    },
  };
}

export function tintEffect(color: string, amount: number): PixelEffect {
  return {
    id: "transition-tint",
    apply(ctx: DomCanvasContext, width: number, height: number) {
      ctx.save();
      ctx.globalCompositeOperation = "source-atop";
      ctx.globalAlpha = Math.max(0, Math.min(1, amount));
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
    },
  };
}

/** True when the pose leaves nothing visible, so drawing can be skipped. */
export function poseIsInvisible(pose: TransitionPose): boolean {
  if (pose.alpha <= 0) return true;
  const reveal = pose.reveal;
  if (!reveal) return false;
  if (reveal.kind === "rect") return reveal.x1 - reveal.x0 <= 0 || reveal.y1 - reveal.y0 <= 0;
  if (reveal.kind === "circle") return reveal.radius <= 0;
  return reveal.amount <= 0;
}

/** Applies a pose to a media clip's frame plan. */
export function applyPoseToState(
  state: RenderFrameState,
  pose: TransitionPose,
  canvasWidth: number,
  canvasHeight: number,
): void {
  state.alpha *= pose.alpha;
  if (pose.offsetX !== 0 || pose.offsetY !== 0 || pose.scale !== 1) {
    const { dest, anchor } = state;
    const centerX = dest.x + dest.w / 2;
    const centerY = dest.y + dest.h / 2;
    const shiftX = pose.offsetX * canvasWidth;
    const shiftY = pose.offsetY * canvasHeight;
    const width = dest.w * pose.scale;
    const height = dest.h * pose.scale;
    state.dest = {
      x: centerX - width / 2 + shiftX,
      y: centerY - height / 2 + shiftY,
      w: width,
      h: height,
    };
    state.anchor = {
      x: centerX + (anchor.x - centerX) * pose.scale + shiftX,
      y: centerY + (anchor.y - centerY) * pose.scale + shiftY,
    };
  }
  if (pose.reveal) state.effects.push(revealEffect(pose.reveal));
  if (pose.tint) state.effects.push(tintEffect(pose.tint.color, pose.tint.amount));
}

export const transitionStage: RenderStage = {
  id: "transition",
  run(input) {
    const { clip, state, tail, document } = input;
    let pose: TransitionPose | null = null;
    if (tail) {
      const into = Math.max(0, state.clipTime - clip.duration);
      const progress = ease(tail.spec.easing, tail.duration > 0 ? into / tail.duration : 1);
      pose = transitionPose(tail.spec.type, "out", progress, "cross");
    } else {
      const active = activeTransition(clip, state.clipTime);
      if (active) {
        const mode = active.edge === "in" && cutPredecessor(document, clip) ? "cross" : "edge";
        pose = transitionPose(active.spec.type, active.edge, active.progress, mode);
      }
    }
    if (!pose) return;
    if (clip.kind !== "media") {
      state.alpha *= overlayAlphaForPose(pose);
      if (state.alpha <= 0) state.skip = true;
      return;
    }
    if (poseIsInvisible(pose)) {
      state.skip = true;
      return;
    }
    applyPoseToState(state, pose, input.canvasWidth, input.canvasHeight);
  },
};
