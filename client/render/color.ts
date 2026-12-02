// Stage 5: colour grading -> state.effects. Owner: stream C1.
//
// The grade is built from per-channel lookup tables (exposure, white balance, shadows and
// highlights, lift/gamma/gain, curves) plus optional HSL band and 3D LUT passes, then
// applied on the scratch canvas in one byte-level pass. A neutral grade pushes nothing.
// Scalar tone fields may be keyframed (color.temperature, color.exposure, ...).

import { buildGrade, gradePixels, type Grade } from "../../shared/color-math";
import { resolveColor, type ClipColor } from "../../shared/features/color";
import { animated } from "./pipeline";
import { pixelEffect } from "./pixels";
import type { RenderFrameState, RenderStage } from "./types";

const ANIMATED_FIELDS = ["temperature", "tint", "exposure", "highlights", "shadows"] as const;

// A clip's colour object is stable between frames until the document changes, so the lookup
// tables are built once per object. WeakMap entries go away with the document.
const staticGrades = new WeakMap<object, Grade | null>();

function gradeFor(state: RenderFrameState, color: ClipColor): Grade | null {
  const animatedColor: ClipColor = { ...color };
  let moving = false;
  for (const field of ANIMATED_FIELDS) {
    const key = `color.${field}`;
    if (state.animated[key] !== undefined) {
      animatedColor[field] = animated(state, key, color[field]);
      moving = true;
    }
  }
  if (moving) return buildGrade(animatedColor);
  if (!staticGrades.has(color)) staticGrades.set(color, buildGrade(color));
  return staticGrades.get(color) ?? null;
}

export const colorStage: RenderStage = {
  id: "color",
  run(input) {
    const { clip, state } = input;
    const grade = gradeFor(state, resolveColor(clip));
    if (!grade) return;
    state.effects.push(pixelEffect("grade", (data) => gradePixels(data, grade)));
  },
};
