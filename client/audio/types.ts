// Shapes shared by the audio stages and the code that wires them. Specs are plain data
// ("what this stage does for one clip"), built by each stage's pure `describe`; `build`
// turns a spec into Web Audio nodes. Nothing in this file touches an AudioContext.

import type { EditorDocument, MediaClip } from "../../shared/editor";
import type { AudioEqBandId } from "../../shared/features/audio";
import type { DomAudioContext, DomAudioNode } from "../dom";
import type { Curve, TimelineAnchor } from "./curve";

export interface GainSpec {
  stage: "gain";
  /** Linear gain, 0 to 2. 0 when the clip or its track is muted / not audible. */
  gain: number;
}
export interface FadeSpec {
  stage: "fade";
  curve: Curve;
}
export interface PanSpec {
  stage: "pan";
  pan: number;
}
export interface EqSpec {
  stage: "eq";
  /** Only the bands that are not at 0 dB, low to high. */
  bands: { id: AudioEqBandId; type: string; frequency: number; q: number; gain: number }[];
}
export interface CompressorSpec {
  stage: "compressor";
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  knee: number;
  /** Makeup gain in dB. */
  makeup: number;
}
export interface ReverbSpec {
  stage: "reverb";
  mix: number;
  decay: number;
}
export interface DelaySpec {
  stage: "delay";
  time: number;
  feedback: number;
  mix: number;
}
export interface DuckSpec {
  stage: "duck";
  curve: Curve;
}
export type StageSpec =
  | GainSpec
  | FadeSpec
  | PanSpec
  | EqSpec
  | CompressorSpec
  | ReverbSpec
  | DelaySpec
  | DuckSpec;

export interface PlanOptions {
  /**
   * The legacy real-time capture path: the media element still applies volume and mute,
   * and there is no timeline clock, so gain, fades and ducking are left out.
   */
  captured?: boolean;
}

/** What the chain does for one clip: the non-empty stage specs by stage id. */
export interface ClipAudioPlan {
  clipId: string | null;
  specs: Record<string, StageSpec>;
  /** Stable text of the specs; two plans with the same key build the same graph. */
  key: string;
}

export interface AudioStageInput {
  context: DomAudioContext;
  /** The media clip using this asset (the first one on the timeline), if any. */
  clip?: MediaClip;
  document: EditorDocument;
  /** Node to read from. Return it unchanged when the stage does nothing. */
  upstream: DomAudioNode;
  /** This stage's spec for the clip; absent means do nothing. */
  spec?: StageSpec;
  /** Maps timeline seconds onto the context clock for automation. */
  anchor?: TimelineAnchor;
  /** Stages push every node they create here so the caller can disconnect them later. */
  created?: DomAudioNode[];
}

export interface AudioStage {
  id: string;
  /** Pure. What this stage does for `clip`, or null when it has nothing to do. */
  describe?(clip: MediaClip, document: EditorDocument, options: PlanOptions): StageSpec | null;
  build(input: AudioStageInput): DomAudioNode;
}

/** Records and returns a node a stage created. */
export function track<T extends DomAudioNode>(input: AudioStageInput, node: T): T {
  input.created?.push(node);
  return node;
}
