import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { scopeSchema } from "./scope";

const stateSchema = z
  .strictObject({
    status: z.enum(["missing", "downloading", "ready", "failed"]),
    bytesDone: z.number().int().min(0),
    bytesTotal: z.number().int().min(0),
    file: z.string().max(200).nullable(),
    error: z.string().max(80).nullable(),
  })
  .strict();

export const captionStatusSchema = z
  .strictObject({
    model: z
      .strictObject({
        id: z.string(),
        title: z.string(),
        repository: z.string(),
        revision: z.string(),
        host: z.string(),
        licence: z.string(),
        language: z.string(),
        bytes: z.number().int(),
      })
      .strict(),
    state: stateSchema,
    /** Whether the host can serve the bundled recognition runtime (older hosts cannot). */
    runtime: z.enum(["ready", "unavailable"]),
    runtimeReason: z.string().max(80).nullable(),
  })
  .strict();
export type CaptionStatus = z.infer<typeof captionStatusSchema>;

export const getCaptionStatus = defineRpc({
  name: "get_caption_status",
  input: scopeSchema,
  output: captionStatusSchema,
  agent: {
    title: "Check local auto-captions",
    description:
      "Read whether the optional local speech model for auto-captions is downloaded (missing, downloading, ready, failed) and whether this host can run it. Recognition runs in the open editor panel (Captions tool > Auto-captions) after the person downloads the model and chooses a clip; it adds ordinary captions as one undo step. This tool cannot download the model or start recognition, and the model is never downloaded without the person's consent. To add captions yourself, use add_subtitle with your own transcript.",
  },
});

export const startCaptionModelDownload = defineRpc({
  name: "start_caption_model_download",
  input: scopeSchema
    .extend({
      /** The person's explicit consent to download from the stated host. Anything but true is refused. */
      consent: z.literal(true),
    })
    .strict(),
  output: captionStatusSchema,
});

export const cancelCaptionModelDownload = defineRpc({
  name: "cancel_caption_model_download",
  input: scopeSchema,
  output: captionStatusSchema,
});

export const deleteCaptionModel = defineRpc({
  name: "delete_caption_model",
  input: scopeSchema,
  output: captionStatusSchema,
});

export const readCaptionAsset = defineRpc({
  name: "read_caption_asset",
  input: scopeSchema
    .extend({
      /** "model" files by their repository path, "runtime" files by their vendor name. */
      kind: z.enum(["model", "runtime"]),
      name: z.string().min(1).max(200),
      offset: z
        .number()
        .int()
        .min(0)
        .max(1024 * 1024 * 1024),
      length: z
        .number()
        .int()
        .min(1)
        .max(1024 * 1024),
    })
    .strict(),
  output: z
    .strictObject({
      data: z.string(),
      offset: z.number().int().min(0),
      length: z.number().int().min(0),
      eof: z.boolean(),
    })
    .strict(),
});
