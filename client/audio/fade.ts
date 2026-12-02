// Audio stage 2: fade in / out. Owner: stream D.
// Linear gain ramp over the first `fadeIn` and last `fadeOut` seconds of the clip, written
// as automation against the timeline clock (see TimelineAnchor), so a playback that starts
// mid-fade starts at the right level. Fades longer than the clip shrink to fit.

import type { EditorDocument, MediaClip } from "../../shared/editor";
import { effectiveFades } from "../../shared/features/audio";
import { fadeCurve, scheduleCurve, IDENTITY_ANCHOR } from "./curve";
import { track, type AudioStage, type FadeSpec } from "./types";

export function describeFade(clip: MediaClip): FadeSpec | null {
  const fades = effectiveFades(clip);
  const curve = fadeCurve({ start: clip.start, duration: clip.duration, ...fades });
  return curve ? { stage: "fade", curve } : null;
}

export const fadeAudioStage: AudioStage = {
  id: "fade",
  describe(clip, _document: EditorDocument, options) {
    return options.captured ? null : describeFade(clip);
  },
  build(input) {
    const spec = input.spec;
    if (spec?.stage !== "fade") return input.upstream;
    const node = track(input, input.context.createGain());
    scheduleCurve(node.gain, spec.curve, input.anchor ?? IDENTITY_ANCHOR);
    input.upstream.connect(node);
    return node;
  },
};
