// Runs the stage list. Owner: render-pipeline foundation. Stage authors do not edit this.

import type { VideoClip } from "../../shared/editor";
import type { RenderFrameState, RenderStage, RenderStageInput } from "./types";

/**
 * Runs stages in order, awaiting each. Stops as soon as a stage sets `state.skip`
 * (checked before every stage, including after the last one has run).
 */
export async function runClipStages(
  stages: readonly RenderStage[],
  input: RenderStageInput,
): Promise<void> {
  for (const stage of stages) {
    if (input.state.skip) return;
    await stage.run(input);
  }
}

/** Identity frame plan: full source onto the full canvas, no rotation/filters/effects. */
export function createFrameState(input: {
  clip: VideoClip;
  frameTime: number;
  canvasWidth: number;
  canvasHeight: number;
  sourceWidth: number;
  sourceHeight: number;
}): RenderFrameState {
  const { clip, frameTime, canvasWidth, canvasHeight } = input;
  const clipTime = frameTime - clip.start;
  return {
    clipTime,
    sourceTime: clip.inPoint + clipTime,
    skip: false,
    alpha: clip.opacity,
    src: { x: 0, y: 0, w: input.sourceWidth || canvasWidth, h: input.sourceHeight || canvasHeight },
    dest: { x: 0, y: 0, w: canvasWidth, h: canvasHeight },
    rotation: 0,
    flipH: false,
    flipV: false,
    anchor: { x: canvasWidth / 2, y: canvasHeight / 2 },
    filters: [],
    composite: "source-over",
    animated: {},
    effects: [],
  };
}

/**
 * Value of a property for this frame: the keyframe-evaluated one when the keyframes
 * stage set it, otherwise `fallback` (the clip's static value). Property names are the
 * dotted paths used in `clip.keyframes`, for example "transform.x" or "opacity".
 */
export function animated(state: RenderFrameState, property: string, fallback: number): number {
  const value = state.animated[property];
  return value === undefined ? fallback : value;
}
