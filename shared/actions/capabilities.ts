import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { videoCapabilitiesSchema } from "../capabilities";
import { videoAssetSchema, videoClipSchema, videoTrackSchema } from "../editor";
import { visualStateSchema } from "../features/visual-state";
import { scopeSchema } from "./scope";

export const getVideoCapabilities = defineRpc({
  name: "get_video_capabilities",
  input: scopeSchema.extend({ operation: z.string().min(1).max(64).optional() }).strict(),
  output: videoCapabilitiesSchema,
  agent: {
    title: "Inspect video editor capabilities",
    description:
      "Read what this video editor supports: project limits, clip and track kinds, the operation types apply_video_edit accepts, allowed enumerations and numeric ranges, and which features are implemented (schema, operations, rendering, panel) and per-feature editing notes. Pass operation (for example trim_clip, or batch) to also get that operation's exact JSON Schema. Read this before using an operation you have not used; only operations listed here exist.",
  },
});

export const getVideoClip = defineRpc({
  name: "get_video_clip",
  input: scopeSchema.extend({ clipId: z.string().min(1).max(64) }).strict(),
  output: z
    .strictObject({
      revision: z.number().int().min(1),
      clip: videoClipSchema,
      track: videoTrackSchema,
      asset: videoAssetSchema.nullable(),
      /** Resolved transform, crop, fit, filters, colour, blend, mask and chroma key (stream C1). */
      visual: visualStateSchema.optional(),
    })
    .strict(),
  agent: {
    title: "Inspect one video clip",
    description:
      "Read one clip of the shared video-editor project by its ID, with its track and source asset. Includes every stored clip setting (transform, filters, colour, keyframes and similar fields appear only when they differ from the default) and a `visual` object with the resolved transform, crop, fit, filters, colour, blend mode, mask, chroma key and look, defaults filled in. Use the returned revision for edits.",
  },
});
