// Stream B (track and clip operations) owns this file. Define new RPC contracts here with defineRpc();
// shared/actions.ts re-exports it. Pair it with server/actions/clips.ts.
import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { scopeSchema } from "./scope";

/** One compact row per clip; use get_video_clip for every stored setting of one clip. */
export const videoClipSummarySchema = z
  .strictObject({
    id: z.string(),
    kind: z.string(),
    trackId: z.string(),
    start: z.number(),
    end: z.number(),
    duration: z.number(),
    label: z.string(),
  })
  .strict();
export type VideoClipSummary = z.infer<typeof videoClipSummarySchema>;

export const listVideoClips = defineRpc({
  name: "list_video_clips",
  input: scopeSchema
    .extend({
      trackId: z.string().min(1).max(64).optional(),
      kind: z.enum(["media", "title", "shape", "adjustment"]).optional(),
      /** Keep clips that overlap the time range [from, to] in seconds. */
      from: z.number().min(0).max(3600).optional(),
      to: z.number().min(0).max(3600).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    })
    .strict(),
  output: z
    .strictObject({
      revision: z.number().int().min(1),
      total: z.number().int().min(0),
      clips: z.array(videoClipSummarySchema),
      tracks: z.array(
        z
          .strictObject({
            id: z.string(),
            kind: z.string(),
            name: z.string(),
            muted: z.boolean(),
            hidden: z.boolean(),
            locked: z.boolean(),
            solo: z.boolean(),
          })
          .strict(),
      ),
    })
    .strict(),
  agent: {
    title: "List video clips",
    description:
      "List the clips of the shared video-editor project as compact rows (id, kind, track, start, end, duration, label), ordered by track then start, with the track list including locked and solo state. Optional filters: trackId, kind, and a time range from/to (clips overlapping it). Use it to find clip IDs, gaps and neighbours before ripple_delete_clip, close_gap, move_clips, roll_edit or slide_clip, then read get_video_clip for one clip's full settings. Use the returned revision for edits.",
  },
});
