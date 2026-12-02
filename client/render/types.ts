// Shared types for the per-clip render pipeline. Owner: the render-pipeline foundation
// (this file is a contract; change it only by adding optional fields, because every
// stage file depends on it). Stages are listed in ./index.ts.
//
// A frame is drawn like this: composition.ts builds one RenderStageInput per active
// clip and runs CLIP_STAGES over it in order. Early stages only PLAN the frame by
// mutating `input.state`; the `draw` stage then applies that plan to the canvas. After
// every clip is drawn, FRAME_STAGES run once for document-level overlays (captions).

import type { EditorDocument, VideoAsset, VideoClip } from "../../shared/editor";
import type { TransitionSpec } from "../../shared/features/transition";
import type { DomCanvas, DomCanvasContext, DomImage, DomVideo } from "../dom";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/**
 * A post-process callback. The draw stage renders the clip into a scratch canvas the
 * size of the destination rect, calls each effect in order, then blits the scratch
 * canvas to the real context. `ctx` is the scratch canvas context.
 */
export interface PixelEffect {
  id: string;
  apply(ctx: DomCanvasContext, width: number, height: number): void;
  /**
   * Optional byte-level form of the same effect. The draw stage reads the scratch canvas
   * once, runs every consecutive effect that has `pixels`, and writes it back once.
   */
  pixels?(data: Uint8ClampedArray, width: number, height: number): void;
}

/** Mutable per-clip frame plan. Created fresh for every clip on every frame. */
export interface RenderFrameState {
  /** Seconds since the clip started on the timeline (frameTime - clip.start). */
  clipTime: number;
  /** Seconds into the source media to show. Set by the speed stage. */
  sourceTime: number;
  /** Set true by any stage to drop this clip for the frame; later stages do not run. */
  skip: boolean;
  /** Final globalAlpha for the clip. Starts at clip.opacity. */
  alpha: number;
  /** Source rectangle in source pixels (what part of the media to show). */
  src: Rect;
  /** Destination rectangle in canvas pixels (where it lands before rotation/flip). */
  dest: Rect;
  /** Rotation in degrees clockwise about `anchor`. */
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  /** Pivot for rotation and flips, in canvas pixels. Defaults to the dest rect centre. */
  anchor: Point;
  /** CSS `ctx.filter` fragments, joined with spaces by the draw stage. */
  filters: string[];
  /** globalCompositeOperation for the draw. "source-over" is normal blending. */
  composite: string;
  /** Keyframe-evaluated values keyed by dotted property path (see `animated`). */
  animated: Record<string, number>;
  /** Pixel post-processing run on a scratch canvas by the draw stage. */
  effects: PixelEffect[];
  /**
   * Set by the composite stage when the canvas lacks the blend mode's compositing
   * operation: the draw stage then blends per pixel (value is a `BlendMode`).
   */
  blendFallback?: string;
}

export interface RenderStageInput {
  ctx: DomCanvasContext;
  clip: VideoClip;
  document: EditorDocument;
  /** Timeline time of the frame being drawn, in seconds. */
  frameTime: number;
  /** Decoded source for media clips (video or image). Null for overlay clips. */
  element: DomVideo | DomImage | null;
  /** Asset behind a media clip, null for overlay clips. */
  asset: VideoAsset | null;
  /** Natural size of the source media in pixels (0 when unknown). */
  sourceWidth: number;
  sourceHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  /** True while real-time playback or export drives the frame (never seek then). */
  playing: boolean;
  state: RenderFrameState;
  /** Seek the video element to `sourceTime`; resolves false when the seek failed. */
  seek(sourceTime: number): Promise<boolean>;
  /**
   * Set (by the engine) when this clip is the OUTGOING half of a cut, drawn past its own
   * end underneath the incoming clip whose `transition.in` is `spec`. `duration` is the
   * overlap in seconds. Only the transition stage reads it.
   */
  tail?: { spec: TransitionSpec; duration: number };
  /** Borrow a scratch canvas of at least w x h (reused between calls; contents undefined). */
  scratch(w: number, h: number): DomCanvas;
}

/** One step of per-clip drawing. Must ignore clip kinds it does not handle. */
export interface RenderStage {
  id: string;
  run(input: RenderStageInput): void | Promise<void>;
}

export interface FrameStageInput {
  ctx: DomCanvasContext;
  document: EditorDocument;
  frameTime: number;
  canvasWidth: number;
  canvasHeight: number;
}

/** Document-level overlay that runs once per frame after every clip is drawn. */
export interface FrameStage {
  id: string;
  run(input: FrameStageInput): void | Promise<void>;
}
