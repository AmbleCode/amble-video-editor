// Stage 9: title clips. Owner: stream E (text styling and animation).
//
// Draws clip.title with its stored style (font stack, weight, italic, alignment, line
// height, letter spacing, outline, shadow, background box, wrapping, auto-fit and the
// in/out animation presets). A title with no style fields looks exactly as it always did
// (600 weight system font, centred, 72% box). Move, scale, rotate, filters and blending
// are applied by the draw stage to the whole layer, so this stage draws at canvas
// coordinates on `input.ctx` with state.alpha and never repeats them.

import { resolveTextStyle } from "../../shared/features/text";
import { textAnimationAt, textAnimationInfo } from "../../shared/features/text-animation";
import { renderTextBlock } from "./text-layout";
import type { RenderStage } from "./types";

export const textStage: RenderStage = {
  id: "text",
  run(input) {
    const { clip, document, state } = input;
    if (clip.kind !== "title") return;
    const { title } = clip;
    const style = resolveTextStyle(title);
    const display = style.uppercase ? title.text.toUpperCase() : title.text;
    const frame = textAnimationAt(
      style.animation,
      Math.max(0, state.clipTime),
      clip.duration,
      textAnimationInfo(display),
    );
    renderTextBlock(input.ctx, {
      text: title.text,
      style,
      fontSize: title.fontSize,
      color: title.color,
      background: title.background,
      position: title.position,
      canvasWidth: input.canvasWidth,
      canvasHeight: input.canvasHeight,
      scale: input.canvasHeight / document.height,
      alpha: state.alpha,
      frame,
    });
  },
};
