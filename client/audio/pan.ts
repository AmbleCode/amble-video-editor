// Audio stage 3: stereo pan. Owner: stream D.
// A StereoPannerNode when pan is not 0; mono sources are up-mixed by the node.

import { track, type AudioStage } from "./types";

export const panAudioStage: AudioStage = {
  id: "pan",
  describe(clip) {
    const pan = clip.audio?.pan ?? 0;
    return pan === 0 ? null : { stage: "pan", pan };
  },
  build(input) {
    const spec = input.spec;
    if (spec?.stage !== "pan") return input.upstream;
    const node = track(input, input.context.createStereoPanner());
    node.pan.value = spec.pan;
    input.upstream.connect(node);
    return node;
  },
};
