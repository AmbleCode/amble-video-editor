// Audio stage 6: reverb. Owner: stream D.
// Parallel wet path through a ConvolverNode whose impulse response is synthesised from
// `decay` (impulse.ts), mixed with the dry signal on an equal-power curve into one output.

import { fillImpulse, impulseLength } from "./impulse";
import { resolveClipAudio } from "../../shared/features/audio";
import type { DomAudioBuffer, DomAudioContext } from "../dom";
import { track, type AudioStage, type ReverbSpec } from "./types";

const impulseCache = new Map<string, DomAudioBuffer>();
const IMPULSE_CACHE_LIMIT = 6;

function impulseFor(context: DomAudioContext, decay: number): DomAudioBuffer {
  const key = `${context.sampleRate}:${decay}`;
  const cached = impulseCache.get(key);
  if (cached) return cached;
  const length = impulseLength(context.sampleRate, decay);
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel += 1)
    fillImpulse(buffer.getChannelData(channel), channel);
  if (impulseCache.size >= IMPULSE_CACHE_LIMIT) {
    const oldest = impulseCache.keys().next().value;
    if (oldest !== undefined) impulseCache.delete(oldest);
  }
  impulseCache.set(key, buffer);
  return buffer;
}

export function reverbMixGains(mix: number): { dry: number; wet: number } {
  return { dry: Math.cos((mix * Math.PI) / 2), wet: Math.sin((mix * Math.PI) / 2) };
}

export const reverbAudioStage: AudioStage = {
  id: "reverb",
  describe(clip): ReverbSpec | null {
    const reverb = resolveClipAudio(clip).reverb;
    return reverb ? { stage: "reverb", ...reverb } : null;
  },
  build(input) {
    const spec = input.spec;
    if (spec?.stage !== "reverb") return input.upstream;
    const { dry, wet } = reverbMixGains(spec.mix);
    const out = track(input, input.context.createGain());
    const dryGain = track(input, input.context.createGain());
    const wetGain = track(input, input.context.createGain());
    const convolver = track(input, input.context.createConvolver());
    convolver.buffer = impulseFor(input.context, spec.decay);
    dryGain.gain.value = dry;
    wetGain.gain.value = wet;
    input.upstream.connect(dryGain);
    dryGain.connect(out);
    input.upstream.connect(convolver);
    convolver.connect(wetGain);
    wetGain.connect(out);
    return out;
  },
};
