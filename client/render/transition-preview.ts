// Draws one frame of a transition between two stand-in clips, for the Transitions panel's
// thumbnails. It uses the same pose maths and pixel effects as the real stage, so a
// thumbnail always matches what the canvas will do. Owner: stream C2.

import {
  transitionPose,
  type TransitionPose,
  type TransitionType,
} from "../../shared/features/transition";
import type { DomCanvas, DomCanvasContext } from "../dom";
import { poseIsInvisible, revealEffect, tintEffect } from "./transition";

export interface PreviewPalette {
  background: string;
  outgoing: string;
  incoming: string;
  ink: string;
}

function drawLayer(
  ctx: DomCanvasContext,
  scratch: DomCanvas,
  width: number,
  height: number,
  fill: string,
  letter: string,
  letterX: number,
  ink: string,
  pose: TransitionPose,
): void {
  if (poseIsInvisible(pose)) return;
  if (scratch.width !== width) scratch.width = width;
  if (scratch.height !== height) scratch.height = height;
  const layer = scratch.getContext("2d");
  if (!layer) return;
  layer.clearRect(0, 0, width, height);
  layer.fillStyle = fill;
  layer.fillRect(0, 0, width, height);
  layer.fillStyle = ink;
  layer.globalAlpha = 0.9;
  layer.font = `700 ${Math.round(height * 0.42)}px system-ui, sans-serif`;
  layer.textAlign = "center";
  layer.textBaseline = "middle";
  layer.fillText(letter, width * letterX, height / 2 + height * 0.03);
  layer.globalAlpha = 1;
  if (pose.reveal) revealEffect(pose.reveal).apply(layer, width, height);
  if (pose.tint) tintEffect(pose.tint.color, pose.tint.amount).apply(layer, width, height);
  const scaledWidth = width * pose.scale;
  const scaledHeight = height * pose.scale;
  ctx.save();
  ctx.globalAlpha = pose.alpha;
  ctx.drawImage(
    scratch,
    0,
    0,
    width,
    height,
    (width - scaledWidth) / 2 + pose.offsetX * width,
    (height - scaledHeight) / 2 + pose.offsetY * height,
    scaledWidth,
    scaledHeight,
  );
  ctx.restore();
}

/** Outgoing clip "A" under incoming clip "B" at eased progress 0..1. */
export function drawTransitionPreview(
  ctx: DomCanvasContext,
  scratch: DomCanvas,
  type: TransitionType,
  progress: number,
  width: number,
  height: number,
  palette: PreviewPalette,
): void {
  ctx.save();
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
  drawLayer(
    ctx,
    scratch,
    width,
    height,
    palette.outgoing,
    "A",
    0.3,
    palette.ink,
    transitionPose(type, "out", progress, "cross"),
  );
  drawLayer(
    ctx,
    scratch,
    width,
    height,
    palette.incoming,
    "B",
    0.7,
    palette.ink,
    transitionPose(type, "in", progress, "cross"),
  );
}
