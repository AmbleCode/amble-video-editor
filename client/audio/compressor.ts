// Audio stage 5: dynamics compressor. Owner: stream D.
// A DynamicsCompressorNode followed by a makeup GainNode (dB) when the clip has an enabled
// compressor section.

import { resolveClipAudio } from "../../shared/features/audio";
import { track, type AudioStage, type CompressorSpec } from "./types";

export const compressorAudioStage: AudioStage = {
  id: "compressor",
  describe(clip): CompressorSpec | null {
    const compressor = resolveClipAudio(clip).compressor;
    return compressor ? { stage: "compressor", ...compressor } : null;
  },
  build(input) {
    const spec = input.spec;
    if (spec?.stage !== "compressor") return input.upstream;
    const node = track(input, input.context.createDynamicsCompressor());
    node.threshold.value = spec.threshold;
    node.knee.value = spec.knee;
    node.ratio.value = spec.ratio;
    node.attack.value = spec.attack;
    node.release.value = spec.release;
    input.upstream.connect(node);
    if (spec.makeup === 0) return node;
    const makeup = track(input, input.context.createGain());
    makeup.gain.value = Math.pow(10, spec.makeup / 20);
    node.connect(makeup);
    return makeup;
  },
};
