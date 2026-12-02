// The ONLY stage registry. Order here is draw order.
//
// Registering a new stage is one append-only line in the right list: import it and add it
// at the position it must run. Do not reorder existing entries. Stage files never import
// each other; they communicate only through `input.state` (see ./types.ts).
//
//   speed -> keyframes -> transform -> filters -> color -> composite -> transition
//   -> draw (media blit) -> text (title clips) -> shapes (shape clips)
//
// Planning stages (speed .. transition) only mutate state; draw, text and shapes put
// pixels on the canvas. FRAME_STAGES run once after every clip has been drawn.

import { colorStage } from "./color";
import { compositeStage } from "./composite";
import { drawStage, overlayFinishStage } from "./draw";
import { filtersStage } from "./filters";
import { keyframesStage } from "./keyframes";
import { shapesStage } from "./shapes";
import { speedStage } from "./speed";
import { subtitlesStage } from "./subtitles";
import { textStage } from "./text";
import { transformStage } from "./transform";
import { transitionStage } from "./transition";
import type { FrameStage, RenderStage } from "./types";

export const CLIP_STAGES: readonly RenderStage[] = [
  speedStage,
  keyframesStage,
  transformStage,
  filtersStage,
  colorStage,
  compositeStage,
  transitionStage,
  drawStage,
  textStage,
  shapesStage,
  // Last: puts a transformed title/shape layer back on the canvas (see draw.ts).
  overlayFinishStage,
];

export const FRAME_STAGES: readonly FrameStage[] = [subtitlesStage];

export { createFrameState, runClipStages, animated } from "./pipeline";
export type {
  FrameStage,
  FrameStageInput,
  PixelEffect,
  Point,
  Rect,
  RenderFrameState,
  RenderStage,
  RenderStageInput,
} from "./types";
