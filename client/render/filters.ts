// Stage 4: per-clip filters -> state.filters (CSS ctx.filter fragments) and
// state.effects (pixel work CSS cannot express). Owner: stream C1.
//
// brightness/contrast/saturation/hue/blur/grayscale/sepia/invert become CSS filter
// fragments applied on the final blit. vignette, grain and sharpen are pixel effects on
// the scratch canvas. Nothing is pushed for neutral values, so an unfiltered clip keeps
// the plain drawImage path. Keyframed values (filters.<name>) arrive through animated().

import { FILTER_RANGES, resolveFilters } from "../../shared/features/filters";
import { animated } from "./pipeline";
import { grainPixels, pixelEffect, sharpenPixels, vignetteEffect } from "./pixels";
import type { RenderFrameState, RenderStage } from "./types";

type FilterName = keyof typeof FILTER_RANGES;

function value(state: RenderFrameState, name: FilterName, base: number): number {
  const [min, max] = FILTER_RANGES[name];
  return Math.min(max, Math.max(min, animated(state, `filters.${name}`, base)));
}

const fixed = (number: number): string => String(Math.round(number * 1000) / 1000);

export const filtersStage: RenderStage = {
  id: "filters",
  run(input) {
    const { clip, state } = input;
    const filters = resolveFilters(clip);
    const get = (name: FilterName) => value(state, name, filters[name]);
    const fragments: string[] = [];
    const brightness = get("brightness");
    if (brightness !== 0) fragments.push(`brightness(${fixed(1 + brightness)})`);
    const contrast = get("contrast");
    if (contrast !== 0) fragments.push(`contrast(${fixed(1 + contrast)})`);
    const saturation = get("saturation");
    if (saturation !== 0) fragments.push(`saturate(${fixed(1 + saturation)})`);
    const hue = get("hue");
    if (hue !== 0) fragments.push(`hue-rotate(${fixed(hue)}deg)`);
    const blur = get("blur");
    if (blur > 0) {
      // Blur is stored in project pixels; scale to the canvas being drawn.
      const scale = input.canvasHeight / Math.max(1, input.document.height);
      fragments.push(`blur(${fixed(blur * scale)}px)`);
    }
    for (const name of ["grayscale", "sepia", "invert"] as const) {
      const amount = get(name);
      if (amount > 0) fragments.push(`${name}(${fixed(amount)})`);
    }
    state.filters.push(...fragments);

    const vignette = get("vignette");
    if (vignette > 0) state.effects.push(vignetteEffect(vignette));
    const sharpen = get("sharpen");
    if (sharpen > 0) {
      state.effects.push(
        pixelEffect("sharpen", (data, width, height) =>
          sharpenPixels(data, width, height, sharpen),
        ),
      );
    }
    const grain = get("grain");
    if (grain > 0) {
      // Seeded by the frame number so a given frame renders the same in preview and export.
      const seed = Math.floor(state.clipTime * Math.max(1, input.document.fps)) + 1;
      state.effects.push(
        pixelEffect("grain", (data, width, height) =>
          grainPixels(data, width, height, grain, seed),
        ),
      );
    }
  },
};
