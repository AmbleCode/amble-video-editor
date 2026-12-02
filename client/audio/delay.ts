// Audio stage 7: echo / delay. Owner: stream D.
// Dry signal passes straight through; a DelayNode with a feedback loop (feedback < 0.95)
// feeds a wet gain (`mix`) that is summed with it into one output node.

import { resolveClipAudio } from "../../shared/features/audio";
import { track, type AudioStage, type DelaySpec } from "./types";

export const delayAudioStage: AudioStage = {
  id: "delay",
  describe(clip): DelaySpec | null {
    const delay = resolveClipAudio(clip).delay;
    return delay ? { stage: "delay", ...delay } : null;
  },
  build(input) {
    const spec = input.spec;
    if (spec?.stage !== "delay") return input.upstream;
    const out = track(input, input.context.createGain());
    const delay = track(input, input.context.createDelay(2));
    const feedback = track(input, input.context.createGain());
    const wet = track(input, input.context.createGain());
    delay.delayTime.value = spec.time;
    feedback.gain.value = spec.feedback;
    wet.gain.value = spec.mix;
    input.upstream.connect(out);
    input.upstream.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(wet);
    wet.connect(out);
    return out;
  },
};
