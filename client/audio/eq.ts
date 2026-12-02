// Audio stage 4: five-band EQ. Owner: stream D.
// One BiquadFilter per band that is not at 0 dB, in series: low shelf, three peaking
// bands, high shelf (AUDIO_EQ_BANDS has the frequencies).

import { AUDIO_EQ_BANDS, resolveClipAudio } from "../../shared/features/audio";
import { track, type AudioStage, type EqSpec } from "./types";

export const eqAudioStage: AudioStage = {
  id: "eq",
  describe(clip): EqSpec | null {
    const gains = resolveClipAudio(clip).eq;
    const bands = AUDIO_EQ_BANDS.filter((band) => gains[band.id] !== 0).map((band) => ({
      id: band.id,
      type: band.type as string,
      frequency: band.frequency as number,
      q: band.q as number,
      gain: gains[band.id],
    }));
    return bands.length > 0 ? { stage: "eq", bands } : null;
  },
  build(input) {
    const spec = input.spec;
    if (spec?.stage !== "eq") return input.upstream;
    let tail = input.upstream;
    for (const band of spec.bands) {
      const node = track(input, input.context.createBiquadFilter());
      node.type = band.type;
      node.frequency.value = band.frequency;
      node.Q.value = band.q;
      node.gain.value = band.gain;
      tail.connect(node);
      tail = node;
    }
    return tail;
  },
};
