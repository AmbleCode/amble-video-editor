import { z } from "zod";
import type { EditorDocument } from "../editor";
import { fail } from "./common";
import { resolveFit } from "./transform";
import { withField } from "./visual-ops";
import { defineFeatureOperation, type EditorFeature } from "./types";

// Reframe a whole project to another aspect ratio in one history step (ADR 0431).
// Clip transforms are fractions of the canvas, so a new canvas size keeps their layout; what
// has to change with the shape is how each picture sits in the frame, which is `fit`.
// The idea of "ratio plus fit applied to the whole project" comes from OpenMotion's
// reframe-canvas (Apache-2.0); no code is taken from it.

export const REFRAME_RATIOS = {
  "16:9": [16, 9],
  "9:16": [9, 16],
  "1:1": [1, 1],
  "4:5": [4, 5],
  "4:3": [4, 3],
  "21:9": [21, 9],
} as const satisfies Record<string, readonly [number, number]>;
export type ReframeRatio = keyof typeof REFRAME_RATIOS;
export const REFRAME_FITS = ["contain", "cover"] as const;

const MAX_WIDTH = 7680;
const MAX_HEIGHT = 4320;
const MIN_SIDE = 160;

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/**
 * The canvas for `ratio` that keeps the longer side of the current canvas, scaled down when
 * that would exceed the document limits. Both sides are even numbers.
 */
export function reframeSize(
  current: { width: number; height: number },
  ratio: ReframeRatio,
): { width: number; height: number } {
  const [a, b] = REFRAME_RATIOS[ratio];
  const longer = Math.max(current.width, current.height);
  let width = a >= b ? longer : (longer * a) / b;
  let height = a >= b ? (longer * b) / a : longer;
  const shrink = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height);
  width = even(width * shrink);
  height = even(height * shrink);
  if (width < MIN_SIDE || height < MIN_SIDE) fail("VIDEO_EDITOR_REFRAME_SIZE");
  return { width, height };
}

const reframeProject = defineFeatureOperation(
  z
    .strictObject({
      type: z.literal("reframe_project"),
      ratio: z.enum(Object.keys(REFRAME_RATIOS) as [ReframeRatio, ...ReframeRatio[]]),
      fit: z.enum(REFRAME_FITS),
    })
    .strict(),
  (document, operation) => {
    const size = reframeSize(document, operation.ratio);
    let changed = size.width !== document.width || size.height !== document.height;
    const clips = document.clips.map((clip) => {
      if (clip.kind !== "media") return clip;
      if (resolveFit(clip) === operation.fit) return clip;
      changed = true;
      return withField(clip, "fit", operation.fit, "contain");
    });
    if (!changed) return null;
    const next: EditorDocument = { ...document, ...size, clips };
    return { document: next, label: `Reframe to ${operation.ratio} (${operation.fit})` };
  },
);

export const reframeFeature = {
  id: "reframe",
  title: "Reframe project",
  status: { schema: true, operations: true, render: true, ui: false },
  operations: [reframeProject] as const,
  validators: [],
  capabilities: {
    enums: { reframeRatios: Object.keys(REFRAME_RATIOS), reframeFits: REFRAME_FITS },
    ranges: {},
  },
  agentNotes: [
    "reframe_project {ratio, fit} changes the whole project to another shape in one undo step: ratio is one of 16:9, 9:16, 1:1, 4:5, 4:3, 21:9 and the canvas keeps its longer side (reduced if it would pass the size limits); fit (contain or cover) is set on every media clip, replacing any fit chosen earlier, including stretch. Positions are canvas fractions, so titles, shapes and picture-in-picture clips keep their relative place. Reframing back with the original ratio and fit restores the picture, because nothing is cropped in the data.",
  ],
} satisfies EditorFeature;
