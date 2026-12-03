// Audio routing as an ordered stage list. Owner: stream D (clip audio).
//
// A clip's audio is described first, then wired:
//   1. `planClipAudio` asks every stage's pure `describe` what it does for the clip and
//      returns plain data (a ClipAudioPlan). Tests, the preview graph and the offline mix
//      all start from the same plan.
//   2. `buildAudioChain` folds AUDIO_STAGES over a source node, each stage turning its spec
//      into Web Audio nodes, and connects the tail to the destination.
// A stage with nothing to do for a clip returns `upstream` unchanged without creating nodes.
//
// Order: gain (volume, mute, solo) -> fade -> pan -> EQ -> compressor -> reverb -> delay ->
// duck. Registering a stage is one append-only line in AUDIO_STAGES, in signal-flow order.

import type { EditorDocument, MediaClip } from "../../shared/editor";
import type { DomAudioContext, DomAudioNode } from "../dom";
import { compressorAudioStage } from "./compressor";
import { IDENTITY_ANCHOR, type TimelineAnchor } from "./curve";
import { delayAudioStage } from "./delay";
import { duckAudioStage } from "./duck";
import { eqAudioStage } from "./eq";
import { fadeAudioStage } from "./fade";
import { gainAudioStage } from "./gain";
import { panAudioStage } from "./pan";
import { reverbAudioStage } from "./reverb";
import type { AudioStage, ClipAudioPlan, PlanOptions, StageSpec } from "./types";

export type { AudioStage, AudioStageInput, ClipAudioPlan, PlanOptions, StageSpec } from "./types";

export const AUDIO_STAGES: readonly AudioStage[] = [
  gainAudioStage,
  fadeAudioStage,
  panAudioStage,
  eqAudioStage,
  compressorAudioStage,
  reverbAudioStage,
  delayAudioStage,
  duckAudioStage,
];

export function firstMediaClipForAsset(
  document: EditorDocument,
  assetId: string,
): MediaClip | undefined {
  return document.clips.find(
    (candidate): candidate is MediaClip =>
      candidate.kind === "media" && candidate.assetId === assetId,
  );
}

/** What each stage does for `clip`. Pure; `undefined` clip gives an empty plan. */
export function planClipAudio(
  document: EditorDocument,
  clip: MediaClip | undefined,
  options: PlanOptions = {},
  stages: readonly AudioStage[] = AUDIO_STAGES,
): ClipAudioPlan {
  const specs: Record<string, StageSpec> = {};
  if (clip) {
    for (const stage of stages) {
      const spec = stage.describe?.(clip, document, options) ?? null;
      if (spec) specs[stage.id] = spec;
    }
  }
  return { clipId: clip?.id ?? null, specs, key: JSON.stringify(specs) };
}

/**
 * Folds AUDIO_STAGES over `source`, connects the tail to `destination`, returns the tail.
 * Without `clip`, the first media clip of `assetId` is used. Pass `created` to learn which
 * nodes the stages made, so the chain can be taken apart again.
 */
export function buildAudioChain(input: {
  context: DomAudioContext;
  source: DomAudioNode;
  destination: DomAudioNode;
  document: EditorDocument;
  assetId?: string;
  clip?: MediaClip;
  plan?: ClipAudioPlan;
  anchor?: TimelineAnchor;
  options?: PlanOptions;
  stages?: readonly AudioStage[];
  created?: DomAudioNode[];
}): DomAudioNode {
  const stages = input.stages ?? AUDIO_STAGES;
  const clip =
    input.clip ??
    (input.assetId ? firstMediaClipForAsset(input.document, input.assetId) : undefined);
  const plan = input.plan ?? planClipAudio(input.document, clip, input.options, stages);
  let tail = input.source;
  for (const stage of stages) {
    const spec = plan.specs[stage.id];
    tail = stage.build({
      context: input.context,
      ...(clip ? { clip } : {}),
      document: input.document,
      upstream: tail,
      ...(spec ? { spec } : {}),
      anchor: input.anchor ?? IDENTITY_ANCHOR,
      ...(input.created ? { created: input.created } : {}),
    });
  }
  tail.connect(input.destination);
  return tail;
}
