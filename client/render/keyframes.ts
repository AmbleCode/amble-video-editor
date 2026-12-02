// Stage 2: keyframe evaluation. Owner: stream C2 (keyframes and easing).
//
// For each property in `clip.keyframes` (dotted paths such as "opacity", "transform.x",
// "filters.blur"; the animatable list is ANIMATABLE_PROPERTIES in
// shared/features/keyframes.ts) the track is evaluated at `state.clipTime` and the result
// is clamped to the property's range and written to `state.animated[path]`. Later stages
// read it with `animated(state, "transform.x", staticValue)` from ./pipeline. Opacity is
// folded into `state.alpha` here, because the engine starts alpha at the static opacity.
//
// `clipTime` is timeline time since the clip started, so keyframes are unaffected by speed
// or reverse. For the outgoing tail of a transition it runs past the clip's duration and the
// last keyframe value simply holds.

import { clampToProperty, evaluateKeyframes } from "../../shared/features/keyframes";
import type { RenderStage } from "./types";

export const keyframesStage: RenderStage = {
  id: "keyframes",
  run(input) {
    const { clip, state } = input;
    const tracks = clip.keyframes;
    if (!tracks) return;
    for (const [property, frames] of Object.entries(tracks)) {
      if (frames.length === 0) continue;
      const value = clampToProperty(property, evaluateKeyframes(frames, state.clipTime));
      if (!Number.isFinite(value)) continue;
      state.animated[property] = value;
    }
    const opacity = state.animated.opacity;
    if (opacity !== undefined) state.alpha = opacity;
  },
};
