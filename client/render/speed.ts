// Stage 1: time map. Owner: stream C2 (speed / reverse).
//
// Maps timeline time to source time (`clipSourceTime` in shared/features/speed.ts), then
// seeks the video when the engine is paused. Forward: inPoint + clipTime * speed. Reversed:
// the mirrored position inPoint + sourceSpan - clipTime * speed, which always needs a seek
// because media elements cannot play backwards, so a reversed clip seeks on every frame even
// while playing (a decoder seek per frame: slower and less smooth than forward playback, and
// a frame that cannot be seeked in time is skipped). Forward playback never seeks here:
// `syncPlayback` in composition.ts keeps the element running at `playbackRate = speed` using
// the same map. Source time is clamped inside the asset, so the tail of a transition (which
// reads past the clip's end) holds the last frame instead of failing.

import { clampSourceTime, clipSourceTime } from "../../shared/features/speed";
import type { RenderStage } from "./types";

export const speedStage: RenderStage = {
  id: "speed",
  async run(input) {
    const { clip, state } = input;
    if (clip.kind !== "media") return;
    // Audio assets draw nothing, and syncPlayback already drives their element.
    if (input.asset?.kind === "audio") return;
    const isVideo = input.asset?.kind === "video";
    const mapped = clipSourceTime(clip, state.clipTime);
    state.sourceTime = isVideo ? clampSourceTime(mapped, input.asset?.duration) : mapped;
    if (isVideo && (!input.playing || clip.reverse === true)) {
      if (!(await input.seek(state.sourceTime))) state.skip = true;
    }
  },
};
