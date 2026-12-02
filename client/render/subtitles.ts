// Frame stage: captions burned into the picture. Owner: stream E.
//
// Runs once per frame after every clip, for preview and export alike. Draws the cues of
// document.subtitles whose [start, end) contains `frameTime`, using the cue's own style
// over the document caption style over the defaults (shared/features/subtitles.ts).
// Cues showing at the same time and position are stacked so none hides another.

import { activeCues, resolveCaptionStyle } from "../../shared/features/subtitles";
import { textAnimationAt, textAnimationInfo } from "../../shared/features/text-animation";
import { renderTextBlock } from "./text-layout";
import type { FrameStage } from "./types";

export const subtitlesStage: FrameStage = {
  id: "subtitles",
  run(input) {
    const { document, frameTime, canvasWidth, canvasHeight } = input;
    const cues = activeCues(document.subtitles, frameTime);
    if (cues.length === 0) return;
    const scale = canvasHeight / document.height;
    const stacked: Record<string, number> = { top: 0, middle: 0, bottom: 0 };
    for (const cue of cues) {
      const caption = resolveCaptionStyle(document.subtitleStyle, cue.style);
      const display = caption.text.uppercase ? cue.text.toUpperCase() : cue.text;
      const frame = textAnimationAt(
        caption.text.animation,
        Math.max(0, frameTime - cue.start),
        cue.end - cue.start,
        textAnimationInfo(display),
      );
      const placed = renderTextBlock(input.ctx, {
        text: cue.text,
        style: caption.text,
        fontSize: caption.fontSize,
        color: caption.color,
        background: caption.background,
        position: caption.position,
        canvasWidth,
        canvasHeight,
        scale,
        alpha: 1,
        frame,
        stackOffset: stacked[caption.position] ?? 0,
      });
      if (placed) {
        stacked[caption.position] = (stacked[caption.position] ?? 0) + placed.box.h + 6 * scale;
      }
    }
  },
};
