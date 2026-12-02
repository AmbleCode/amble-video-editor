// Audio stage 1: clip gain. Owner: stream D.
// Clip volume (0 to 2) and every reason a clip is silent (clip mute, track mute, a hidden
// track, another track soloed) become one GainNode. The media element stays at volume 1
// because HTMLMediaElement.volume cannot go above 1. Nothing is created at unity gain.

import type { EditorDocument, MediaClip } from "../../shared/editor";
import { isTrackAudible } from "../../shared/features/track-utils";
import { track, type AudioStage, type GainSpec } from "./types";

/** True when the clip's own mute switch and its track state let it be heard. */
export function isClipAudible(document: EditorDocument, clip: MediaClip): boolean {
  if (clip.muted) return false;
  const owner = document.tracks.find((candidate) => candidate.id === clip.trackId);
  if (!owner) return false;
  return isTrackAudible(document.tracks, owner);
}

export function describeGain(clip: MediaClip, document: EditorDocument): GainSpec | null {
  const gain = isClipAudible(document, clip) ? Math.max(0, Math.min(2, clip.volume)) : 0;
  return gain === 1 ? null : { stage: "gain", gain };
}

export const gainAudioStage: AudioStage = {
  id: "gain",
  describe(clip, document, options) {
    return options.captured ? null : describeGain(clip, document);
  },
  build(input) {
    const spec = input.spec;
    if (spec?.stage !== "gain") return input.upstream;
    const node = track(input, input.context.createGain());
    node.gain.value = spec.gain;
    input.upstream.connect(node);
    return node;
  },
};
