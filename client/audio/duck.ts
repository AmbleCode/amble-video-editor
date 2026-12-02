// Audio stage 8: ducking. Owner: stream D.
// Lowers a clip (typically music) while "voice" clips are present on the timeline. This is
// timeline-driven, not signal-driven: the dip is a gain curve computed from where the voice
// clips are (curve.ts `duckCurve`), scheduled ahead of time, so preview and export agree and
// the dip can land exactly on the first word. It does not listen to the voice, so a quiet
// stretch inside a voice clip still ducks, and a voice clip that is fading in ducks at full
// depth from its first frame.
//
// Voice clips: media clips on another track that are audible (clip not muted, volume above
// 0, track not muted/hidden/outside a solo) and whose asset is audio or video. With
// `duck.sourceTrackId` only that track's clips count; without it every such clip that is
// not itself ducking counts.

import type { EditorDocument, MediaClip } from "../../shared/editor";
import { resolveClipAudio, type ResolvedDuck } from "../../shared/features/audio";
import { duckCurve, IDENTITY_ANCHOR, scheduleCurve, type Interval } from "./curve";
import { isClipAudible } from "./gain";
import { track, type AudioStage, type DuckSpec } from "./types";

export function voiceIntervals(
  document: EditorDocument,
  clip: MediaClip,
  duck: Pick<ResolvedDuck, "sourceTrackId">,
): Interval[] {
  const start = clip.start;
  const end = clip.start + clip.duration;
  const assets = new Map(document.assets.map((asset) => [asset.id, asset]));
  const voices: Interval[] = [];
  for (const candidate of document.clips) {
    if (candidate.kind !== "media" || candidate.id === clip.id) continue;
    if (candidate.trackId === clip.trackId) continue;
    if (duck.sourceTrackId !== undefined && candidate.trackId !== duck.sourceTrackId) continue;
    if (duck.sourceTrackId === undefined && resolveClipAudio(candidate).duck) continue;
    if (!(candidate.volume > 0) || !isClipAudible(document, candidate)) continue;
    const asset = assets.get(candidate.assetId);
    if (!asset || asset.missing || (asset.kind !== "audio" && asset.kind !== "video")) continue;
    const from = Math.max(start, candidate.start);
    const to = Math.min(end, candidate.start + candidate.duration);
    if (to > from) voices.push({ start: from, end: to });
  }
  return voices;
}

export function describeDuck(clip: MediaClip, document: EditorDocument): DuckSpec | null {
  const duck = resolveClipAudio(clip).duck;
  if (!duck) return null;
  const curve = duckCurve({
    voices: voiceIntervals(document, clip, duck),
    amount: duck.amount,
    attack: duck.attack,
    release: duck.release,
    notBefore: clip.start,
  });
  return curve ? { stage: "duck", curve } : null;
}

export const duckAudioStage: AudioStage = {
  id: "duck",
  describe(clip, document, options) {
    return options.captured ? null : describeDuck(clip, document);
  },
  build(input) {
    const spec = input.spec;
    if (spec?.stage !== "duck") return input.upstream;
    const node = track(input, input.context.createGain());
    scheduleCurve(node.gain, spec.curve, input.anchor ?? IDENTITY_ANCHOR);
    input.upstream.connect(node);
    return node;
  },
};
